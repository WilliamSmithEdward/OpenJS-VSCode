/**
 * Keeps the core index synchronized with the workspace, bundled ES/DOM/Node
 * `.d.ts` stubs, `tsconfig.json`, `node_modules/@types`, and open editors.
 */
import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import * as vscode from 'vscode';
import type { Span } from './core/ast';
import { parseEnvKeys, type EnvKeyDecl } from './core/frameworks';
import { globToRegExp, isGitIgnored, matchesAny, parseGitIgnore, tsExcludeToRegExps, type GitIgnoreRule } from './core/glob';
import { Index } from './core/index';
import { openDoc, Service, type Doc } from './core/service';
import { scanStimulusTemplate, stimulusIdentifier, type StimulusRef } from './core/stimulus';
import type { FileInfo } from './core/symbols';
import { extractPackageTypesEntry, normalizeModulePath, parseTsConfig } from './core/tsconfig';
import { mayMention, wordFilter } from './core/words';

const BATCH = 64;
const FOLDER_SETTLE_MS = 1000;
const MAX_NODE_TYPES_FILES = 1500;
const JS_TS_GLOB = '**/*.{js,mjs,cjs,jsx,ts,mts,cts,tsx}';
const TEMPLATE_GLOB = '**/*.{html,htm,php,erb,twig,hbs,njk,vue,svelte}';
const ENV_GLOB = '**/.env{,.local,.example,.development,.production,.test,.sample}';
const JS_TS_RE = /\.[cm]?[jt]sx?$/i;
const decoder = new TextDecoder();

export const JS_TS_LANGS = new Set(['javascript', 'javascriptreact', 'typescript', 'typescriptreact']);

export function isJsTsDocument(doc: vscode.TextDocument): boolean {
  return JS_TS_LANGS.has(doc.languageId) || JS_TS_RE.test(doc.uri.path);
}

export type Text = Pick<Doc, 'src'>;
const lineStarts = new WeakMap<Text, number[]>();

/** Converts a character-offset span to a VS Code Range without requiring a full parse. */
export function rangeOf(doc: Text, span: Span): vscode.Range {
  let starts = lineStarts.get(doc);
  if (!starts) {
    starts = [0];
    for (let i = doc.src.indexOf('\n'); i >= 0; i = doc.src.indexOf('\n', i + 1)) {
      starts.push(i + 1);
    }
    lineStarts.set(doc, starts);
  }
  const position = (offset: number): vscode.Position => {
    let low = 0;
    let high = starts.length - 1;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if (starts[mid] <= offset) low = mid;
      else high = mid - 1;
    }
    return new vscode.Position(low, Math.max(0, offset - starts[low]));
  };
  return new vscode.Range(position(span.start), position(span.end));
}

function declarationFingerprint(info: FileInfo): string {
  const parts: string[] = [];
  for (const s of info.symbols) {
    const params = s.params?.map((p) => `${p.rest ? '...' : ''}${p.name}:${p.type ?? ''}`).join(',') ?? '';
    const members = s.members?.map((m) => `${m.kind}:${m.name}:${m.type ?? ''}`).join(';') ?? '';
    parts.push(`${s.kind}:${s.fqn}:${s.type ?? ''}:${s.exported ? '1' : '0'}:${s.deprecated ? '1' : '0'}:(${params}):[${members}]`);
  }
  return parts.join('\n');
}

export class Workspace implements vscode.Disposable {
  readonly index = new Index();
  readonly service = new Service(this.index);
  ready: Promise<void> = Promise.resolve();
  indexing = false;
  indexed = false;

  private readonly open = new Map<string, { version: number; doc: Doc }>();
  private readonly stale = new Set<vscode.TextDocument>();
  private readonly stubs = new Set<string>();
  private readonly words = new Map<string, Uint32Array>();
  private readonly stimulusRefs = new Map<string, StimulusRef[]>();
  private readonly envKeys = new Map<string, EnvKeyDecl[]>();
  private readonly reads = new Map<string, number>();
  private readSeq = 0;
  private readonly excludes = new Map<string, RegExp[]>();
  private readonly folderExcludes = new Map<string, { tsExcludes: RegExp[]; tsGlobs: string[]; gitIgnore: GitIgnoreRule[] }>();
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChange = this.changed.event;
  private readonly declChanged = new vscode.EventEmitter<string>();
  readonly onDidChangeDeclarations = this.declChanged.event;
  private readonly disposables: vscode.Disposable[] = [this.changed, this.declChanged];

  constructor(private readonly stubsFolder: vscode.Uri, private readonly log: vscode.LogOutputChannel) {
    const watcher = vscode.workspace.createFileSystemWatcher(JS_TS_GLOB);
    const fromDisk = (uri: vscode.Uri): void => {
      const key = uri.toString();
      const hasLiveDoc = this.open.has(key)
        || vscode.workspace.textDocuments.some((d) => !d.isClosed && d.uri.toString() === key);
      if (!hasLiveDoc && this.isIndexable(uri) && !this.excluded(uri)) {
        void this.indexFile(uri, this.maxFileSize(uri)).then((updated) => {
          if (updated) this.changed.fire();
        });
      }
    };

    const tsConfigWatcher = vscode.workspace.createFileSystemWatcher('**/{tsconfig,jsconfig}.json');
    const gitIgnoreWatcher = vscode.workspace.createFileSystemWatcher('**/.gitignore');
    const reloadConfig = (): void => {
      void this.loadProjectConfig().then(() => {
        this.pruneExcluded();
        if (!this.indexing) this.declChanged.fire('');
        this.changed.fire();
      });
    };

    const templateWatcher = vscode.workspace.createFileSystemWatcher(TEMPLATE_GLOB);
    const onTemplateChange = (uri: vscode.Uri): void => {
      if (!this.excluded(uri) && this.hasStimulusControllers()) {
        void this.indexTemplateFile(uri).then(() => this.changed.fire());
      }
    };

    const envWatcher = vscode.workspace.createFileSystemWatcher(ENV_GLOB);
    const onEnvChange = (uri: vscode.Uri): void => {
      if (!this.excluded(uri)) {
        void this.indexEnvFile(uri).then(() => this.changed.fire());
      }
    };

    const deleted = new Set<string>();
    const created = new Set<string>();
    let settle: ReturnType<typeof setTimeout> | undefined;
    const within = (folders: Set<string>, uri: string): boolean => {
      for (let slash = uri.lastIndexOf('/'); slash > 0; slash = uri.lastIndexOf('/', slash - 1)) {
        if (folders.has(uri.slice(0, slash))) return true;
      }
      return false;
    };

    const settled = async (): Promise<void> => {
      let dirty = false;
      const gone = new Set(deleted);
      deleted.clear();
      for (const key of [...this.index.files.keys()]) {
        if (within(gone, key) && !this.open.has(key)) {
          this.forget(key);
          dirty = true;
        }
      }
      const uris = new Set(created);
      created.clear();
      for (const uri of [...uris].filter((t) => !within(uris, t)).map((t) => vscode.Uri.parse(t))) {
        const stat = await Promise.resolve(vscode.workspace.fs.stat(uri)).catch(() => undefined);
        if (stat && stat.type & vscode.FileType.Directory) {
          const maxSize = this.maxFileSize(uri);
          const files = (await vscode.workspace.findFiles(new vscode.RelativePattern(uri, JS_TS_GLOB), this.excludeGlob()))
            .filter((file) => !this.open.has(file.toString()) && !this.excluded(file));
          for (let i = 0; i < files.length; i += BATCH) {
            const results = await Promise.all(files.slice(i, i + BATCH).map((f) => this.indexFile(f, maxSize)));
            if (results.some(Boolean)) dirty = true;
          }
        }
      }
      if (dirty) this.changed.fire();
    };

    const later = (): void => {
      clearTimeout(settle);
      settle = setTimeout(() => void settled().catch((e) => this.log.debug(`Folders not updated: ${String(e)}`)), FOLDER_SETTLE_MS);
    };

    const MAX_PENDING_WATCH_URIS = 2000;
    const anyWatcher = vscode.workspace.createFileSystemWatcher('**', false, true, false);
    this.disposables.push(
      anyWatcher,
      anyWatcher.onDidCreate((uri) => {
        if (!JS_TS_RE.test(uri.path) && !this.excluded(uri) && created.size < MAX_PENDING_WATCH_URIS) {
          created.add(uri.toString());
          later();
        }
      }),
      anyWatcher.onDidDelete((uri) => {
        if (!JS_TS_RE.test(uri.path) && !this.excluded(uri) && deleted.size < MAX_PENDING_WATCH_URIS) {
          deleted.add(uri.toString());
          later();
        }
      }),
      { dispose: () => clearTimeout(settle) },
      tsConfigWatcher,
      tsConfigWatcher.onDidCreate(reloadConfig),
      tsConfigWatcher.onDidChange(reloadConfig),
      tsConfigWatcher.onDidDelete(reloadConfig),
      gitIgnoreWatcher,
      gitIgnoreWatcher.onDidCreate(reloadConfig),
      gitIgnoreWatcher.onDidChange(reloadConfig),
      gitIgnoreWatcher.onDidDelete(reloadConfig),
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration('openjs.index.exclude')) {
          this.excludes.clear();
          this.pruneExcluded();
          this.changed.fire();
        }
      }),
      templateWatcher,
      templateWatcher.onDidCreate(onTemplateChange),
      templateWatcher.onDidChange(onTemplateChange),
      templateWatcher.onDidDelete((uri) => {
        if (this.stimulusRefs.delete(uri.toString())) this.changed.fire();
      }),
      envWatcher,
      envWatcher.onDidCreate(onEnvChange),
      envWatcher.onDidChange(onEnvChange),
      envWatcher.onDidDelete((uri) => {
        if (this.envKeys.delete(uri.toString())) this.changed.fire();
      }),
      watcher,
      watcher.onDidCreate(fromDisk),
      watcher.onDidChange(fromDisk),
      watcher.onDidDelete((uri) => {
        const key = uri.toString();
        const existed = this.index.files.has(key);
        this.forget(key);
        if (existed && !this.indexing) this.declChanged.fire(key);
        this.changed.fire();
      }),
      vscode.workspace.onDidChangeTextDocument((event) => {
        if (isJsTsDocument(event.document) && this.isIndexable(event.document.uri)) {
          this.stale.add(event.document);
        }
      }),
      vscode.workspace.onDidCloseTextDocument((document) => {
        this.stale.delete(document);
        const key = document.uri.toString();
        if (this.open.delete(key)) {
          if (document.uri.scheme === 'untitled' || this.excluded(document.uri)) {
            this.forget(key);
            if (!this.indexing) this.declChanged.fire(key);
            this.changed.fire();
          } else {
            fromDisk(document.uri);
          }
        }
      }),
      vscode.workspace.onDidDeleteFiles((event) => {
        for (const uri of event.files) {
          this.forgetPrefix(uri.toString());
          if (!this.indexing) this.declChanged.fire(uri.toString());
        }
        this.changed.fire();
      }),
      vscode.workspace.onDidRenameFiles((event) => {
        for (const { oldUri, newUri } of event.files) {
          this.forgetPrefix(oldUri.toString());
          if (!this.indexing) this.declChanged.fire(oldUri.toString());
          if (JS_TS_RE.test(newUri.path)) fromDisk(newUri);
          else if (!this.excluded(newUri)) {
            created.add(newUri.toString());
            later();
          }
        }
        this.changed.fire();
      }),
    );
  }

  dispose(): void {
    vscode.Disposable.from(...this.disposables).dispose();
    this.open.clear();
    this.stale.clear();
    this.words.clear();
    this.stimulusRefs.clear();
    this.envKeys.clear();
    this.reads.clear();
    this.excludes.clear();
    this.folderExcludes.clear();
  }

  isStub(uri: string): boolean {
    return this.stubs.has(uri);
  }

  counts(): { files: number; symbols: number; stubFiles: number; stubSymbols: number } {
    let files = 0;
    let symbols = 0;
    let stubFiles = 0;
    let stubSymbols = 0;
    for (const [uri, info] of this.index.files) {
      if (this.stubs.has(uri)) {
        stubFiles++;
        stubSymbols += info.symbols.length;
      } else {
        files++;
        symbols += info.symbols.length;
      }
    }
    return { files, symbols, stubFiles, stubSymbols };
  }

  isIndexable(uri: vscode.Uri): boolean {
    return uri.scheme === 'file' || uri.scheme === 'untitled'
      || vscode.workspace.workspaceFolders?.some((f) => f.uri.scheme === uri.scheme) === true;
  }

  private maxFileSize(scope?: vscode.Uri): number {
    return vscode.workspace.getConfiguration('openjs.index', scope).get<number>('maxFileSize', 1_000_000);
  }

  private excludeGlob(): string | null {
    const exclude = [...vscode.workspace.getConfiguration('openjs.index').get<string[]>('exclude', [])];
    for (const rules of this.folderExcludes.values()) {
      for (const g of rules.tsGlobs) exclude.push(g);
    }
    return exclude.length > 0 ? `{${exclude.join(',')}}` : null;
  }

  isExcluded(uri: vscode.Uri): boolean {
    return this.excluded(uri);
  }

  private excluded(uri: vscode.Uri): boolean {
    const rel = this.relPathFor(uri);
    const globs = vscode.workspace.getConfiguration('openjs.index', uri).get<string[]>('exclude', []);
    const key = globs.join('\n');
    let compiled = this.excludes.get(key);
    if (!compiled) {
      this.excludes.set(key, compiled = globs.map(globToRegExp));
    }
    if (matchesAny(rel, compiled)) return true;

    const folder = vscode.workspace.getWorkspaceFolder(uri);
    const rules = folder ? this.folderExcludes.get(folder.uri.toString()) : undefined;
    if (rules) {
      if (rules.tsExcludes.length > 0 && matchesAny(rel, rules.tsExcludes)) return true;
      if (rules.gitIgnore.length > 0 && isGitIgnored(rel, rules.gitIgnore)) return true;
    }
    return false;
  }

  private pruneExcluded(): void {
    for (const key of [...this.index.files.keys()]) {
      if (this.stubs.has(key)) continue;
      if (this.excluded(vscode.Uri.parse(key))) {
        this.forget(key);
      }
    }
    for (const key of [...this.stimulusRefs.keys()]) {
      if (this.excluded(vscode.Uri.parse(key))) this.stimulusRefs.delete(key);
    }
    for (const key of [...this.envKeys.keys()]) {
      if (this.excluded(vscode.Uri.parse(key))) this.envKeys.delete(key);
    }
  }

  relPathFor(uri: vscode.Uri): string {
    const folder = vscode.workspace.getWorkspaceFolder(uri);
    if (folder) return relative(folder.uri.fsPath, uri.fsPath).replace(/\\/g, '/');
    return uri.path.split('/').pop() ?? '';
  }

  flush(): void {
    const changed = [...this.stale];
    this.stale.clear();
    for (const document of changed) {
      if (!document.isClosed) this.doc(document);
    }
  }

  doc(document: vscode.TextDocument): Doc {
    this.stale.delete(document);
    this.flush();
    const key = document.uri.toString();
    const cached = this.open.get(key);
    if (cached?.version === document.version) return cached.doc;

    const rel = this.relPathFor(document.uri);
    const modKey = normalizeModulePath(rel);
    const src = document.getText();
    const limit = Math.max(this.maxFileSize(document.uri) * 4, 4_000_000);
    if (src.length > limit) {
      const empty = openDoc(key, '', rel, modKey);
      this.open.set(key, { version: document.version, doc: empty });
      return empty;
    }
    const doc = openDoc(key, src, rel, modKey);
    this.open.set(key, { version: document.version, doc });
    if (this.isIndexable(document.uri) && !this.excluded(document.uri)) {
      const prev = this.index.files.get(key);
      const prevSig = prev ? declarationFingerprint(prev) : undefined;
      this.index.set(doc.info);
      const nextSig = declarationFingerprint(doc.info);
      if (prevSig !== nextSig) {
        this.declChanged.fire(key);
      }
    }
    return doc;
  }

  async textAt(uri: string): Promise<Text | undefined> {
    this.flush();
    const open = this.open.get(uri);
    if (open) return open.doc;
    const live = vscode.workspace.textDocuments.find((d) => !d.isClosed && d.uri.toString() === uri);
    if (live) {
      const src = live.getText();
      const limit = Math.max(this.maxFileSize(live.uri) * 4, 4_000_000);
      return src.length <= limit ? { src } : undefined;
    }
    try {
      const parsed = vscode.Uri.parse(uri);
      const bytes = parsed.scheme === 'file' ? await readFile(parsed.fsPath) : await vscode.workspace.fs.readFile(parsed);
      const limit = Math.max(this.maxFileSize(parsed) * 4, 4_000_000);
      if (bytes.byteLength > limit) return undefined;
      return { src: decoder.decode(bytes) };
    } catch {
      return undefined;
    }
  }

  async docAt(uri: string): Promise<Doc | undefined> {
    this.flush();
    const open = this.open.get(uri);
    if (open) return open.doc;
    const live = vscode.workspace.textDocuments.find((d) => !d.isClosed && d.uri.toString() === uri);
    if (live) return this.doc(live);
    const text = await this.textAt(uri);
    if (!text) return undefined;
    const parsed = vscode.Uri.parse(uri);
    const rel = this.relPathFor(parsed);
    return openDoc(uri, text.src, rel, normalizeModulePath(rel));
  }

  /** Fast Bloom-filtered list of workspace URIs that may mention `word`. */
  candidateUris(word: string): string[] {
    const out: string[] = [];
    for (const uri of this.index.files.keys()) {
      if (this.stubs.has(uri)) continue;
      const openDocEntry = this.open.get(uri);
      if (openDocEntry) {
        if (openDocEntry.doc.src.includes(word)) out.push(uri);
        continue;
      }
      const filter = this.words.get(uri);
      if (!filter || mayMention(filter, word)) out.push(uri);
    }
    return out;
  }

  private forget(uri: string): void {
    this.reads.delete(uri);
    this.words.delete(uri);
    this.stimulusRefs.delete(uri);
    this.envKeys.delete(uri);
    this.index.delete(uri);
  }

  private forgetPrefix(prefix: string): void {
    const matches = (key: string): boolean => key === prefix || key.startsWith(`${prefix}/`);
    for (const key of [...this.index.files.keys()]) {
      if (matches(key)) this.forget(key);
    }
    for (const key of [...this.stimulusRefs.keys()]) {
      if (matches(key)) this.stimulusRefs.delete(key);
    }
    for (const key of [...this.envKeys.keys()]) {
      if (matches(key)) this.envKeys.delete(key);
    }
  }

  private async indexFile(uri: vscode.Uri, maxSize: number, moduleKeyOverride?: string, isStub = false): Promise<boolean> {
    const key = uri.toString();
    const token = ++this.readSeq;
    this.reads.set(key, token);
    try {
      const bytes = uri.scheme === 'file' ? await readFile(uri.fsPath) : await vscode.workspace.fs.readFile(uri);
      if (this.reads.get(key) !== token || bytes.byteLength > maxSize) return false;
      const src = decoder.decode(bytes);
      const rel = this.relPathFor(uri);
      const modKey = moduleKeyOverride ?? normalizeModulePath(rel);
      const doc = openDoc(key, src, rel, modKey);
      if (this.reads.get(key) !== token) return false;
      const prev = !isStub ? this.index.files.get(key) : undefined;
      const prevSig = prev ? declarationFingerprint(prev) : undefined;
      this.index.set(doc.info);
      if (isStub) {
        this.stubs.add(key);
      } else {
        this.words.set(key, wordFilter(src));
        if (!this.indexing && prevSig !== declarationFingerprint(doc.info)) {
          this.declChanged.fire(key);
        }
      }
      return true;
    } catch (err) {
      // Unreadable or vanished file
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
        const existed = this.index.files.has(key);
        this.forget(key);
        if (existed && !this.indexing) this.declChanged.fire(key);
        return existed;
      }
      return false;
    } finally {
      if (this.reads.get(key) === token) this.reads.delete(key);
    }
  }

  private async loadProjectConfig(): Promise<void> {
    const folders = vscode.workspace.workspaceFolders ?? [];
    this.folderExcludes.clear();
    if (folders.length === 0) {
      this.index.tsconfig = {};
      return;
    }
    let primaryTsConfig: ReturnType<typeof parseTsConfig> = {};
    for (let idx = 0; idx < folders.length; idx++) {
      const folder = folders[idx];
      let tsConfig: ReturnType<typeof parseTsConfig> = {};
      for (const name of ['tsconfig.json', 'jsconfig.json']) {
        const p = join(folder.uri.fsPath, name);
        if (existsSync(p)) {
          try {
            const text = await readFile(p, 'utf8');
            tsConfig = parseTsConfig(text);
            break;
          } catch {
            // ignore
          }
        }
      }
      if (idx === 0) primaryTsConfig = tsConfig;

      const tsExcludes = tsExcludeToRegExps(tsConfig.exclude ?? [], tsConfig.outDir);
      const tsGlobs: string[] = [];
      for (const raw of [...(tsConfig.exclude ?? []), ...(tsConfig.outDir ? [tsConfig.outDir] : [])]) {
        const cleaned = raw.trim().replace(/\\/g, '/').replace(/^(?:\.\/|\/)+/, '').replace(/\/+$/, '');
        if (!cleaned || cleaned.includes('{') || cleaned.includes(',')) continue;
        tsGlobs.push(cleaned.includes('*') ? cleaned : `${cleaned}/**`);
      }

      const gitIgnore: GitIgnoreRule[] = [];
      for (const giRel of ['.gitignore', join('.git', 'info', 'exclude')]) {
        const giPath = join(folder.uri.fsPath, giRel);
        if (existsSync(giPath)) {
          try {
            const text = await readFile(giPath, 'utf8');
            gitIgnore.push(...parseGitIgnore(text));
          } catch {
            // ignore
          }
        }
      }
      this.folderExcludes.set(folder.uri.toString(), { tsExcludes, tsGlobs, gitIgnore });
    }
    this.index.tsconfig = primaryTsConfig;
  }

  private async indexNodeModulesTypes(): Promise<void> {
    if (!vscode.workspace.getConfiguration('openjs.index').get<boolean>('nodeModulesTypes', true)) return;
    const folder = vscode.workspace.workspaceFolders?.[0];
    if (!folder) return;
    const targets: { path: string; dep: string }[] = [];

    // 1. `@types/*` packages
    const typesDir = join(folder.uri.fsPath, 'node_modules', '@types');
    if (existsSync(typesDir)) {
      try {
        const pkgs = await readdir(typesDir, { withFileTypes: true });
        for (const pkg of pkgs) {
          if (!pkg.isDirectory() || targets.length >= MAX_NODE_TYPES_FILES) continue;
          const entry = join(typesDir, pkg.name, 'index.d.ts');
          if (existsSync(entry)) {
            targets.push({ path: entry, dep: pkg.name });
          }
        }
      } catch {
        // ignore
      }
    }

    // 2. Direct dependencies in workspace `package.json` shipping bundled `.d.ts`
    const rootPkg = join(folder.uri.fsPath, 'package.json');
    if (targets.length < MAX_NODE_TYPES_FILES && existsSync(rootPkg)) {
      try {
        const pkgData = JSON.parse(await readFile(rootPkg, 'utf8')) as {
          dependencies?: Record<string, string>;
          devDependencies?: Record<string, string>;
        };
        const names = [...new Set([
          ...Object.keys(pkgData.dependencies ?? {}),
          ...Object.keys(pkgData.devDependencies ?? {}),
        ])].filter((dep) => !dep.startsWith('@types/'));
        const resolved = await Promise.all(names.map(async (dep) => {
          const depDir = join(folder.uri.fsPath, 'node_modules', dep);
          const depPkgPath = join(depDir, 'package.json');
          if (!existsSync(depPkgPath)) return undefined;
          try {
            const depPkg = JSON.parse(await readFile(depPkgPath, 'utf8')) as {
              types?: unknown;
              typings?: unknown;
              exports?: unknown;
            };
            const relTypes = extractPackageTypesEntry(depPkg);
            if (!relTypes) return undefined;
            const dtsPath = join(depDir, relTypes);
            return existsSync(dtsPath) ? { path: dtsPath, dep } : undefined;
          } catch {
            return undefined;
          }
        }));
        for (const item of resolved) {
          if (item && targets.length < MAX_NODE_TYPES_FILES) {
            targets.push(item);
          }
        }
      } catch {
        // ignore
      }
    }

    for (let i = 0; i < targets.length; i += BATCH) {
      await Promise.all(
        targets.slice(i, i + BATCH).map(({ path, dep }) =>
          this.indexFile(vscode.Uri.file(path), 512_000, dep, true)),
      );
    }
  }

  scan(): Promise<void> {
    this.indexing = true;
    const run = async (): Promise<void> => {
      const t0 = Date.now();
      await this.loadProjectConfig();

      // 1. Bundled ES / DOM / Node .d.ts stubs
      try {
        const entries = await vscode.workspace.fs.readDirectory(this.stubsFolder);
        await Promise.all(
          entries
            .filter(([name]) => name.endsWith('.d.ts'))
            .map(([name]) => this.indexFile(vscode.Uri.joinPath(this.stubsFolder, name), 2_000_000, '', true)),
        );
      } catch (e) {
        this.log.warn(`Stubs not loaded: ${String(e)}`);
      }

      // 2. Workspace JS/TS files
      const maxSize = this.maxFileSize();
      const files = (await vscode.workspace.findFiles(JS_TS_GLOB, this.excludeGlob()))
        .filter((f) => !this.excluded(f));
      for (let i = 0; i < files.length; i += BATCH) {
        await Promise.all(
          files.slice(i, i + BATCH)
            .filter((f) => !this.open.has(f.toString()))
            .map((f) => this.indexFile(f, maxSize)),
        );
      }

      // 3. Open editors win over disk
      for (const doc of vscode.workspace.textDocuments) {
        if (isJsTsDocument(doc) && this.isIndexable(doc.uri)) this.doc(doc);
      }

      // 4. Optional `node_modules/@types/*` entry stubs
      await this.indexNodeModulesTypes();

      // 5. Stimulus template references (only when workspace contains Stimulus controllers)
      if (this.hasStimulusControllers()) {
        const templates = (await vscode.workspace.findFiles(TEMPLATE_GLOB, this.excludeGlob()))
          .filter((f) => !this.excluded(f));
        for (let i = 0; i < templates.length; i += BATCH) {
          await Promise.all(templates.slice(i, i + BATCH).map((f) => this.indexTemplateFile(f)));
        }
      }

      // 6. `.env*` key names (key names & offsets only; values are never retained)
      const envFiles = (await vscode.workspace.findFiles(ENV_GLOB, this.excludeGlob()))
        .filter((f) => !this.excluded(f));
      for (let i = 0; i < envFiles.length; i += BATCH) {
        await Promise.all(envFiles.slice(i, i + BATCH).map((f) => this.indexEnvFile(f)));
      }

      this.indexing = false;
      this.indexed = true;
      this.log.info(`Indexed ${this.index.files.size} files (${this.index.symbolCount} symbols) in ${Date.now() - t0} ms`);
      this.declChanged.fire('');
      this.changed.fire();
    };
    this.ready = run();
    return this.ready;
  }

  private hasStimulusControllers(): boolean {
    for (const info of this.index.files.values()) {
      if (!info.isDts && stimulusIdentifier(info.relPath)) return true;
    }
    return false;
  }

  private async indexTemplateFile(uri: vscode.Uri): Promise<void> {
    const key = uri.toString();
    try {
      const bytes = await vscode.workspace.fs.readFile(uri);
      if (bytes.byteLength > 512_000) return;
      const text = decoder.decode(bytes);
      if (!text.includes('data-controller') && !text.includes('data-action') && !text.includes('-target')) {
        this.stimulusRefs.delete(key);
        return;
      }
      const refs = scanStimulusTemplate(text);
      if (refs.length > 0) this.stimulusRefs.set(key, refs);
      else this.stimulusRefs.delete(key);
    } catch {
      this.stimulusRefs.delete(key);
    }
  }

  stimulusControllerRefs(controller: string): { uri: string; start: number; end: number }[] {
    const out: { uri: string; start: number; end: number }[] = [];
    const target = controller.toLowerCase();
    for (const [uri, refs] of this.stimulusRefs) {
      for (const r of refs) {
        if (r.kind === 'controller' && r.controller === target) {
          out.push({ uri, start: r.start, end: r.end });
        }
      }
    }
    return out;
  }

  stimulusActionRefs(controller: string, method: string): { uri: string; start: number; end: number }[] {
    const out: { uri: string; start: number; end: number }[] = [];
    const target = controller.toLowerCase();
    for (const [uri, refs] of this.stimulusRefs) {
      for (const r of refs) {
        if (r.kind === 'action' && r.controller === target && r.method === method) {
          out.push({ uri, start: r.start, end: r.end });
        }
      }
    }
    return out;
  }

  stimulusTargetRefs(controller: string, targetName?: string): { uri: string; start: number; end: number }[] {
    const out: { uri: string; start: number; end: number }[] = [];
    const ctrl = controller.toLowerCase();
    for (const [uri, refs] of this.stimulusRefs) {
      for (const r of refs) {
        if (r.kind === 'target' && r.controller === ctrl && (!targetName || r.target === targetName)) {
          out.push({ uri, start: r.start, end: r.end });
        }
      }
    }
    return out;
  }

  private async indexEnvFile(uri: vscode.Uri): Promise<void> {
    const key = uri.toString();
    try {
      const bytes = await vscode.workspace.fs.readFile(uri);
      if (bytes.byteLength > 256_000) return;
      const keys = parseEnvKeys(decoder.decode(bytes));
      if (keys.length > 0) this.envKeys.set(key, keys);
      else this.envKeys.delete(key);
    } catch {
      this.envKeys.delete(key);
    }
  }

  envKeyLocations(name: string): { uri: string; start: number; end: number }[] {
    const out: { uri: string; start: number; end: number }[] = [];
    for (const [uri, keys] of this.envKeys) {
      for (const k of keys) {
        if (k.name === name) out.push({ uri, start: k.start, end: k.end });
      }
    }
    return out;
  }

  envKeyNames(): { name: string; source: string }[] {
    const seen = new Set<string>();
    const out: { name: string; source: string }[] = [];
    for (const [uri, keys] of this.envKeys) {
      const source = this.relPathFor(vscode.Uri.parse(uri));
      for (const k of keys) {
        if (seen.has(k.name)) continue;
        seen.add(k.name);
        out.push({ name: k.name, source });
      }
    }
    return out;
  }
}
