/**
 * External JS/TS analyzer & formatter integration (ESLint, Biome, Oxlint,
 * `tsc`, Prettier), driven from tables and gated on trusted workspaces.
 */
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { parseBiomeJson, parseEslintJson, parseOxlintJson, parseTscOutput, type ExternalDiagnostic } from './core/tools';
import { isJsTsDocument } from './workspace';

const ON_TYPE_DELAY_MS = 600;
const MAX_LINT_BYTES = 16 * 1024 * 1024;
const LINTER_CONFIG_GLOB = '**/{eslint.config.*,biome.json,biome.jsonc,.eslintrc*,.oxlintrc.json,oxlint.json,tsconfig.json}';

interface AnalyzerSpec {
  id: 'eslint' | 'biome' | 'oxlint' | 'tsc';
  source: 'ESLint' | 'Biome' | 'Oxlint' | 'tsc';
  bin: string;
  configFiles: string[];
  args: (file?: string) => string[];
  stdinArgs?: (file: string) => string[];
  parse: (stdout: string) => ExternalDiagnostic[];
}

const ANALYZERS: AnalyzerSpec[] = [
  {
    id: 'eslint',
    source: 'ESLint',
    bin: 'eslint',
    configFiles: [
      'eslint.config.js', 'eslint.config.mjs', 'eslint.config.cjs',
      'eslint.config.ts', 'eslint.config.mts', 'eslint.config.cts',
      '.eslintrc.json', '.eslintrc.js', '.eslintrc.cjs', '.eslintrc.yml', '.eslintrc.yaml',
    ],
    args: (file) => ['--format', 'json', ...(file ? [file] : ['.'])],
    stdinArgs: (file) => ['--format', 'json', '--stdin', '--stdin-filename', file],
    parse: parseEslintJson,
  },
  {
    id: 'biome',
    source: 'Biome',
    bin: 'biome',
    configFiles: ['biome.json', 'biome.jsonc'],
    args: (file) => ['lint', '--reporter=json', ...(file ? [file] : ['.'])],
    stdinArgs: (file) => ['lint', '--reporter=json', '--stdin-file-path', file],
    parse: parseBiomeJson,
  },
  {
    id: 'oxlint',
    source: 'Oxlint',
    bin: 'oxlint',
    configFiles: ['.oxlintrc.json', 'oxlint.json'],
    args: (file) => ['--format', 'json', ...(file ? [file] : ['.'])],
    parse: parseOxlintJson,
  },
  {
    id: 'tsc',
    source: 'tsc',
    bin: 'tsc',
    configFiles: ['tsconfig.json'],
    args: () => ['--noEmit', '--pretty', 'false'],
    parse: parseTscOutput,
  },
];

export interface Tools {
  disposables: vscode.Disposable[];
  /** Formats a document via Prettier or Biome when `openjs.format.engine` selects one; returns `undefined` to fall back to built-in. */
  format(document: vscode.TextDocument): Promise<vscode.TextEdit[] | undefined>;
}

export function registerTools(log: vscode.LogOutputChannel): Tools {
  const collection = vscode.languages.createDiagnosticCollection('openjs-tools');
  const fileGen = new Map<string, number>();
  const savedMtime = new Map<string, number>();
  const onTypeTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const activeStdinProcs = new Map<string, ChildProcess>();
  let genSeq = 0;
  let wsGen = 0;

  const isWin = process.platform === 'win32';
  const normUriKey = (uri: vscode.Uri): string => (isWin ? uri.toString().toLowerCase() : uri.toString());

  const fileMtime = (uri: vscode.Uri): number | undefined => {
    try {
      return statSync(uri.fsPath).mtimeMs;
    } catch {
      return undefined;
    }
  };

  const cancelPendingStdin = (key: string): void => {
    clearTimeout(onTypeTimers.get(key));
    onTypeTimers.delete(key);
    const proc = activeStdinProcs.get(key);
    if (proc) {
      activeStdinProcs.delete(key);
      try {
        proc.kill();
      } catch {
        // already exited
      }
    }
  };

  const clearSourceDiagnostics = (source: string): void => {
    const updates: [vscode.Uri, vscode.Diagnostic[] | undefined][] = [];
    collection.forEach((uri, diags) => {
      if (!diags.some((d) => d.source === source)) return;
      const kept = diags.filter((d) => d.source !== source);
      updates.push([uri, kept.length > 0 ? kept : undefined]);
    });
    for (const [uri, kept] of updates) {
      if (kept) collection.set(uri, kept);
      else collection.delete(uri);
    }
  };

  const invalidateFile = (uri: vscode.Uri): void => {
    const key = normUriKey(uri);
    cancelPendingStdin(key);
    savedMtime.delete(key);
    fileGen.set(key, ++genSeq);
    collection.delete(uri);
    clearSourceDiagnostics('tsc');
  };

  const invalidateAll = (): void => {
    wsGen++;
    for (const key of [...onTypeTimers.keys(), ...activeStdinProcs.keys()]) {
      cancelPendingStdin(key);
    }
    for (const key of fileGen.keys()) {
      fileGen.set(key, ++genSeq);
    }
    savedMtime.clear();
    collection.clear();
  };

  const onDiskChange = (uri: vscode.Uri): void => {
    const key = normUriKey(uri);
    const recorded = savedMtime.get(key);
    if (recorded !== undefined && fileMtime(uri) === recorded) {
      // Ignore the OS watcher echo for a save we just observed in onDidSaveTextDocument.
      return;
    }
    invalidateFile(uri);
  };

  const resolveBin = (folder: vscode.WorkspaceFolder, bin: string, custom: string): [string, string[]] | undefined => {
    if (custom) {
      const parts = custom.split(/\s+/);
      return [parts[0], parts.slice(1)];
    }
    const binExt = process.platform === 'win32' ? '.cmd' : '';
    const localBin = join(folder.uri.fsPath, 'node_modules', '.bin', `${bin}${binExt}`);
    if (existsSync(localBin)) return [localBin, []];
    return undefined;
  };

  const resolveAnalyzer = (spec: AnalyzerSpec, folder: vscode.WorkspaceFolder): [string, string[]] | undefined => {
    const cfg = vscode.workspace.getConfiguration(`openjs.${spec.id}`, folder.uri);
    const custom = cfg.get<string>('command', '').trim();
    const hasConfig = spec.configFiles.some((f) => existsSync(join(folder.uri.fsPath, f)));
    const resolved = resolveBin(folder, spec.bin, custom);
    if (!resolved || (!custom && !hasConfig)) return undefined;
    return resolved;
  };

  const runAnalyzer = (spec: AnalyzerSpec, folder: vscode.WorkspaceFolder, file?: string): Promise<ExternalDiagnostic[]> => {
    const resolved = resolveAnalyzer(spec, folder);
    if (!resolved) return Promise.resolve([]);
    const [cmd, baseArgs] = resolved;

    return new Promise((resolve) => {
      execFile(
        cmd,
        [...baseArgs, ...spec.args(file)],
        { cwd: folder.uri.fsPath, timeout: 30_000, maxBuffer: MAX_LINT_BYTES, shell: process.platform === 'win32' && cmd.endsWith('.cmd') },
        (_err, stdout) => {
          const parsed = spec.parse(stdout);
          log.debug(`${spec.id} reported ${parsed.length} diagnostic(s)`);
          resolve(parsed);
        },
      );
    });
  };

  const runAnalyzerStdin = (
    spec: AnalyzerSpec,
    folder: vscode.WorkspaceFolder,
    file: string,
    src: string,
    key: string,
  ): Promise<ExternalDiagnostic[]> => {
    if (!spec.stdinArgs) return Promise.resolve([]);
    const resolved = resolveAnalyzer(spec, folder);
    if (!resolved) return Promise.resolve([]);
    const [cmd, baseArgs] = resolved;
    const args = [...baseArgs, ...spec.stdinArgs(file)];

    return new Promise((resolve) => {
      const child = spawn(cmd, args, {
        cwd: folder.uri.fsPath,
        shell: process.platform === 'win32' && cmd.endsWith('.cmd'),
      });
      activeStdinProcs.set(key, child);
      const chunks: Buffer[] = [];
      let totalBytes = 0;
      let settled = false;
      const done = (result: ExternalDiagnostic[]): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (activeStdinProcs.get(key) === child) activeStdinProcs.delete(key);
        resolve(result);
      };
      const timer = setTimeout(() => {
        try {
          child.kill();
        } catch {
          // ignore
        }
        done([]);
      }, 15_000);
      child.stderr?.resume();
      child.stdout?.on('data', (c: Buffer) => {
        totalBytes += c.byteLength;
        if (totalBytes > MAX_LINT_BYTES) {
          try {
            child.kill();
          } catch {
            // ignore
          }
          done([]);
          return;
        }
        chunks.push(c);
      });
      child.on('error', () => done([]));
      child.on('close', () => {
        const parsed = spec.parse(Buffer.concat(chunks).toString('utf8'));
        log.debug(`${spec.id} (stdin) reported ${parsed.length} diagnostic(s)`);
        done(parsed);
      });
      child.stdin?.on('error', () => done([]));
      child.stdin?.end(src);
    });
  };

  const scheduleOnTypeLint = (doc: vscode.TextDocument): void => {
    if (!vscode.workspace.isTrusted || doc.uri.scheme !== 'file' || !isJsTsDocument(doc)) return;
    const folder = vscode.workspace.getWorkspaceFolder(doc.uri);
    if (!folder) return;
    const onTypeSpecs = ANALYZERS.filter((spec) =>
      Boolean(spec.stdinArgs)
      && vscode.workspace.getConfiguration(`openjs.${spec.id}`, doc.uri).get<string>('run', 'onSave') === 'onType',
    );
    if (onTypeSpecs.length === 0) return;

    const key = normUriKey(doc.uri);
    const gen = fileGen.get(key) ?? ++genSeq;
    fileGen.set(key, gen);
    clearTimeout(onTypeTimers.get(key));
    onTypeTimers.set(key, setTimeout(async () => {
      onTypeTimers.delete(key);
      if (fileGen.get(key) !== gen || doc.isClosed) return;
      const src = doc.getText();
      if (src.length > MAX_LINT_BYTES) return;
      const all: ExternalDiagnostic[] = [];
      for (const spec of onTypeSpecs) {
        if (fileGen.get(key) !== gen || doc.isClosed) return;
        all.push(...(await runAnalyzerStdin(spec, folder, doc.uri.fsPath, src, key)));
      }
      if (fileGen.get(key) !== gen || doc.isClosed) return;
      publish(all, folder, doc.uri);
    }, ON_TYPE_DELAY_MS));
  };

  const formatExternal = async (document: vscode.TextDocument): Promise<vscode.TextEdit[] | undefined> => {
    const engine = vscode.workspace.getConfiguration('openjs.format', document.uri).get<string>('engine', 'openjs');
    if (engine !== 'prettier' && engine !== 'biome') return undefined;
    if (!vscode.workspace.isTrusted) return [];
    const folder = vscode.workspace.getWorkspaceFolder(document.uri) ?? vscode.workspace.workspaceFolders?.[0];
    if (!folder) return [];

    const custom = vscode.workspace.getConfiguration(`openjs.${engine}`, document.uri).get<string>('command', '').trim();
    const resolved = resolveBin(folder, engine, custom);
    if (!resolved) return [];
    const [cmd, baseArgs] = resolved;
    const args = engine === 'prettier'
      ? [...baseArgs, '--stdin-filepath', document.uri.fsPath]
      : [...baseArgs, 'format', '--stdin-file-path', document.uri.fsPath];

    const src = document.getText();
    const MAX_FORMAT_BYTES = 10 * 1024 * 1024;
    const out = await new Promise<string | undefined>((resolve) => {
      const child = spawn(cmd, args, { cwd: folder.uri.fsPath, shell: process.platform === 'win32' && cmd.endsWith('.cmd') });
      const chunks: Buffer[] = [];
      let totalBytes = 0;
      let settled = false;
      const done = (result: string | undefined): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(result);
      };
      const timer = setTimeout(() => {
        child.kill();
        done(undefined);
      }, 15_000);
      child.stderr?.resume();
      child.stdout?.on('data', (c: Buffer) => {
        totalBytes += c.byteLength;
        if (totalBytes > MAX_FORMAT_BYTES) {
          child.kill();
          done(undefined);
          return;
        }
        chunks.push(c);
      });
      child.on('error', () => done(undefined));
      child.on('close', (code) => done(code === 0 ? Buffer.concat(chunks).toString('utf8') : undefined));
      child.stdin?.on('error', () => done(undefined));
      child.stdin?.end(src);
    });

    if (!out || out === src) return [];
    return [vscode.TextEdit.replace(new vscode.Range(document.positionAt(0), document.positionAt(src.length)), out)];
  };

  const publish = (
    items: ExternalDiagnostic[],
    folder: vscode.WorkspaceFolder,
    singleFile?: vscode.Uri,
    shouldSkipUri?: (uri: vscode.Uri) => boolean,
    clearExisting = true,
  ): number => {
    const grouped = new Map<string, { uri: vscode.Uri; diags: vscode.Diagnostic[] }>();
    for (const d of items) {
      const hasFile = Boolean(d.file && d.file !== '<text>');
      const uri = hasFile
        ? vscode.Uri.file(d.file.startsWith('/') || /^[a-zA-Z]:/.test(d.file) ? d.file : join(folder.uri.fsPath, d.file))
        : singleFile;
      if (!uri) continue;
      const key = normUriKey(uri);
      const range = new vscode.Range(d.line, d.column, d.endLine ?? d.line, d.endColumn ?? d.column + 1);
      const sev = d.severity === 'error' ? vscode.DiagnosticSeverity.Error : vscode.DiagnosticSeverity.Warning;
      const diag = new vscode.Diagnostic(range, d.message, sev);
      diag.source = d.source;
      diag.code = d.code;
      const entry = grouped.get(key);
      if (entry) entry.diags.push(diag);
      else grouped.set(key, { uri, diags: [diag] });
    }
    if (singleFile) {
      const match = grouped.get(normUriKey(singleFile));
      const list = match ? match.diags : [];
      collection.set(singleFile, list);
      return list.length;
    }
    if (clearExisting) collection.clear();
    let published = 0;
    for (const { uri, diags } of grouped.values()) {
      if (shouldSkipUri?.(uri)) continue;
      const existing = clearExisting ? undefined : collection.get(uri);
      const merged = existing && existing.length > 0 ? [...existing, ...diags] : diags;
      collection.set(uri, merged);
      published += diags.length;
    }
    return published;
  };

  const diskWatcher = vscode.workspace.createFileSystemWatcher('**/*.{js,mjs,cjs,jsx,ts,mts,cts,tsx}');
  const configWatcher = vscode.workspace.createFileSystemWatcher(LINTER_CONFIG_GLOB);

  return {
    format: formatExternal,
    disposables: [
      collection,
      diskWatcher,
      diskWatcher.onDidCreate(onDiskChange),
      diskWatcher.onDidChange(onDiskChange),
      diskWatcher.onDidDelete(invalidateFile),
      configWatcher,
      configWatcher.onDidCreate(invalidateAll),
      configWatcher.onDidChange(invalidateAll),
      configWatcher.onDidDelete(invalidateAll),
      {
        dispose: () => {
          wsGen++;
          for (const key of [...onTypeTimers.keys(), ...activeStdinProcs.keys()]) {
            cancelPendingStdin(key);
          }
          fileGen.clear();
          savedMtime.clear();
        },
      },
      vscode.workspace.onDidChangeConfiguration((e) => {
        for (const spec of ANALYZERS) {
          if (!e.affectsConfiguration(`openjs.${spec.id}.run`)) continue;
          const fallback = spec.id === 'tsc' ? 'never' : 'onSave';
          const updates: [vscode.Uri, vscode.Diagnostic[] | undefined][] = [];
          collection.forEach((uri, diags) => {
            if (!diags.some((d) => d.source === spec.source)) return;
            const mode = vscode.workspace.getConfiguration(`openjs.${spec.id}`, uri).get<string>('run', fallback);
            if (mode !== 'never') return;
            const kept = diags.filter((d) => d.source !== spec.source);
            updates.push([uri, kept.length > 0 ? kept : undefined]);
          });
          for (const [uri, kept] of updates) {
            if (kept) collection.set(uri, kept);
            else collection.delete(uri);
          }
        }
      }),
      vscode.workspace.onDidOpenTextDocument(scheduleOnTypeLint),
      vscode.workspace.onDidChangeTextDocument((event) => {
        if (event.contentChanges.length === 0 || event.document.uri.scheme !== 'file' || !isJsTsDocument(event.document)) return;
        invalidateFile(event.document.uri);
        scheduleOnTypeLint(event.document);
      }),
      vscode.workspace.onDidCloseTextDocument((doc) => {
        const key = normUriKey(doc.uri);
        cancelPendingStdin(key);
        fileGen.delete(key);
        savedMtime.delete(key);
      }),
      vscode.workspace.onDidDeleteFiles((e) => {
        for (const uri of e.files) {
          invalidateFile(uri);
          fileGen.delete(normUriKey(uri));
        }
      }),
      vscode.workspace.onDidRenameFiles((e) => {
        for (const { oldUri, newUri } of e.files) {
          invalidateFile(oldUri);
          fileGen.delete(normUriKey(oldUri));
          invalidateFile(newUri);
        }
      }),
      vscode.workspace.onDidSaveTextDocument(async (doc) => {
        if (!vscode.workspace.isTrusted || doc.uri.scheme !== 'file' || !isJsTsDocument(doc)) return;
        const folder = vscode.workspace.getWorkspaceFolder(doc.uri);
        if (!folder) return;
        const key = normUriKey(doc.uri);
        cancelPendingStdin(key);
        const mtime = fileMtime(doc.uri);
        if (mtime !== undefined) savedMtime.set(key, mtime);
        const gen = ++genSeq;
        fileGen.set(key, gen);
        const all: ExternalDiagnostic[] = [];
        for (const spec of ANALYZERS) {
          if (fileGen.get(key) !== gen || doc.isClosed || doc.isDirty) return;
          const mode = vscode.workspace.getConfiguration(`openjs.${spec.id}`, doc.uri).get<string>('run', spec.id === 'tsc' ? 'never' : 'onSave');
          if (mode === 'onSave' || mode === 'onType') {
            all.push(...(await runAnalyzer(spec, folder, doc.uri.fsPath)));
          }
        }
        if (fileGen.get(key) !== gen || doc.isClosed || doc.isDirty) return;
        publish(all, folder, doc.uri);
      }),
      vscode.commands.registerCommand('openjs.analyseWorkspace', async () => {
        if (!vscode.workspace.isTrusted) return;
        const folders = vscode.workspace.workspaceFolders ?? [];
        if (folders.length === 0) return;
        const myWsGen = ++wsGen;
        const startFileGen = new Map(fileGen);
        const perFolder: { folder: vscode.WorkspaceFolder; items: ExternalDiagnostic[] }[] = [];
        for (const folder of folders) {
          const items: ExternalDiagnostic[] = [];
          for (const spec of ANALYZERS) {
            if (myWsGen !== wsGen) return;
            items.push(...(await runAnalyzer(spec, folder)));
          }
          perFolder.push({ folder, items });
        }
        if (myWsGen !== wsGen) return;
        const dirtyKeys = new Set(
          vscode.workspace.textDocuments
            .filter((d) => !d.isClosed && d.isDirty && d.uri.scheme === 'file')
            .map((d) => normUriKey(d.uri)),
        );
        const shouldSkip = (uri: vscode.Uri): boolean => {
          const k = normUriKey(uri);
          return dirtyKeys.has(k) || (fileGen.get(k) ?? 0) !== (startFileGen.get(k) ?? 0);
        };
        collection.clear();
        let totalPublished = 0;
        for (const { folder, items } of perFolder) {
          totalPublished += publish(items, folder, undefined, shouldSkip, false);
        }
        void vscode.window.showInformationMessage(vscode.l10n.t('Workspace analysis finished ({0} issue(s)).', totalPublished));
      }),
    ],
  };
}
