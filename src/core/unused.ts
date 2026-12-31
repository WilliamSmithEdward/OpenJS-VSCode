/**
 * Cross-file workspace dead-code analysis (unused exports, unreferenced files,
 * and single-file dead/unused diagnostics) with zero `vscode` imports.
 */
import { eachChild, pathAt, type Node, type ObjectPattern } from './ast';
import { check as runChecks } from './checks';
import type { Index } from './index';
import type { Doc, Service } from './service';
import { stimulusIdentifier } from './stimulus';
import type { FileInfo, Sym } from './symbols';
import { isTestFilePath } from './testrunner';

export const UNUSED_DIAGNOSTIC_CODES = new Set([
  'unused-import',
  'unused-variable',
  'unused-declaration',
  'unused-private-member',
  'unreachable',
]);

export interface UnusedAnalysisHost {
  readonly index: Index;
  readonly service: Service;
  isStub(uri: string): boolean;
  displayPath(uri: string): string;
  docAt(uri: string): Promise<Doc | undefined>;
  textAt(uri: string): Promise<{ src: string } | undefined>;
  candidateUris(word: string): string[];
  stimulusControllerRefs(controller: string): { uri: string; start: number; end: number }[];
  packageEntryPaths?(): readonly string[];
}

export interface UnusedExportItem {
  name: string;
  fqn: string;
  kind: string;
  file: string;
  line: number;
  column: number;
  usedInternally: boolean;
  usedOnlyInTests?: boolean;
}

export interface UnreferencedFileItem {
  file: string;
  symbols: number;
  lines: number;
  usedOnlyInTests?: boolean;
}

export interface UnusedLocalItem {
  file: string;
  line: number;
  column: number;
  code: string;
  message: string;
}

export interface WorkspaceUnusedOptions {
  /** Optional single file URI to scope export + local analysis. */
  fileUri?: string;
  includeExports?: boolean;
  includeFiles?: boolean;
  includeLocal?: boolean;
  /** When true, ignore imports originating from test files so test-only exports and files are surfaced. */
  ignoreTests?: boolean;
  limit?: number;
  signal?: AbortSignal;
}

export interface WorkspaceUnusedResult {
  filesScanned: number;
  totals: {
    exports: number;
    files: number;
    local: number;
  };
  truncated: boolean;
  unusedExports: UnusedExportItem[];
  unreferencedFiles: UnreferencedFileItem[];
  localIssues: UnusedLocalItem[];
  cancelled?: boolean;
}

const CONFIG_FILE_RE = /(?:^|\/)(?:\.?[a-z0-9_-]+\.config|esbuild|gulpfile|Gruntfile|jest\.setup|vitest\.setup|playwright\.config|cypress\.config|babel\.config|metro\.config|tsup\.config|postcss\.config|tailwind\.config|eslint\.config|prettier\.config|webpack\.config|rollup\.config|vite\.config|next\.config|nuxt\.config|svelte\.config|astro\.config)\.[cm]?[jt]sx?$/i;

const FRAMEWORK_ROUTE_RE = /(?:^|\/)(?:page|layout|route|loading|error|not-found|template|default|middleware|instrumentation|global-error|\+page|\+layout|\+server|\+error|\+hooks(?:\.server|\.client)?|hooks\.(?:server|client)|entry\.(?:client|server)|root)\.[cm]?[jt]sx?$/i;

const COMMON_ENTRY_RE = /(?:^|\/)(?:index|main|app|server|cli|extension|worker|preload)\.[cm]?[jt]sx?$/i;

function normalizeRel(p: string): string {
  return p.trim().replace(/\\/g, '/').replace(/^(?:\.\/|\/)+/, '');
}

/** Extracts relative entry-point paths referenced by `package.json` (`main`, `module`, `bin`, `exports`, `scripts`). */
export function extractPackageEntryPoints(pkgJsonText: string, prefix = ''): string[] {
  const out = new Set<string>();
  let pkg: Record<string, unknown>;
  try {
    pkg = JSON.parse(pkgJsonText) as Record<string, unknown>;
  } catch {
    return [];
  }
  if (!pkg || typeof pkg !== 'object') return [];

  const cleanPrefix = normalizeRel(prefix).replace(/\/+$/, '');
  const withPrefix = (p: string): string => (cleanPrefix ? `${cleanPrefix}/${p}` : p);

  const add = (val: unknown): void => {
    if (typeof val !== 'string') return;
    const norm = normalizeRel(val);
    if (!norm || norm.includes('*')) return;
    out.add(withPrefix(norm));
    // Map common compiled outputs (`out/extension.js`, `dist/index.js`) to source counterparts (`src/...`).
    const mapped = norm.replace(/^(?:out|dist|build)\//, 'src/').replace(/\.([cm]?)js$/i, '.$1ts');
    if (mapped !== norm) out.add(withPrefix(mapped));
    const mappedJs = norm.replace(/^(?:out|dist|build)\//, 'src/');
    if (mappedJs !== norm) out.add(withPrefix(mappedJs));
  };

  const walkExports = (val: unknown, depth = 0): void => {
    if (depth > 6 || !val) return;
    if (typeof val === 'string') {
      add(val);
    } else if (Array.isArray(val)) {
      for (const item of val) walkExports(item, depth + 1);
    } else if (typeof val === 'object') {
      for (const v of Object.values(val as Record<string, unknown>)) {
        walkExports(v, depth + 1);
      }
    }
  };

  add(pkg.main);
  add(pkg.module);
  add(pkg.browser);
  add(pkg.types);
  add(pkg.typings);
  walkExports(pkg.bin);
  walkExports(pkg.exports);

  if (pkg.scripts && typeof pkg.scripts === 'object') {
    for (const cmd of Object.values(pkg.scripts as Record<string, unknown>)) {
      if (typeof cmd !== 'string') continue;
      for (const rawTok of cmd.split(/\s+/)) {
        const tok = rawTok.replace(/^['"]+|['"]+$/g, '');
        if (/\.[cm]?[jt]sx?$/i.test(tok) && /^[\w./-]+$/.test(tok)) {
          add(tok);
        }
      }
    }
  }
  return [...out];
}

/** Extracts positive workspace directory patterns from `package.json` `workspaces` (array or `{ packages: [...] }`). */
export function extractPackageWorkspaces(pkgJsonText: string): string[] {
  let pkg: Record<string, unknown>;
  try {
    pkg = JSON.parse(pkgJsonText) as Record<string, unknown>;
  } catch {
    return [];
  }
  if (!pkg || typeof pkg !== 'object') return [];
  const raw = Array.isArray(pkg.workspaces)
    ? pkg.workspaces
    : (pkg.workspaces && typeof pkg.workspaces === 'object' && Array.isArray((pkg.workspaces as Record<string, unknown>).packages))
      ? (pkg.workspaces as { packages: unknown[] }).packages
      : [];
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!trimmed || trimmed.startsWith('!')) continue;
    const norm = normalizeRel(trimmed).replace(/\/+$/, '');
    if (!norm || norm.includes('..')) continue;
    out.push(norm);
  }
  return out;
}

function buildLineStarts(src: string): number[] {
  const starts = [0];
  for (let i = src.indexOf('\n'); i >= 0; i = src.indexOf('\n', i + 1)) {
    starts.push(i + 1);
  }
  return starts;
}

function offsetToLineCol(starts: readonly number[], offset: number): { line: number; column: number } {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid] <= offset) lo = mid;
    else hi = mid - 1;
  }
  return { line: lo + 1, column: Math.max(1, offset - starts[lo] + 1) };
}

interface NamespaceUsage {
  usedProps: Set<string>;
  escapesWhole: boolean;
}

function isIdentChar(ch: string | undefined): boolean {
  if (!ch) return false;
  return (ch >= 'a' && ch <= 'z')
    || (ch >= 'A' && ch <= 'Z')
    || (ch >= '0' && ch <= '9')
    || ch === '_'
    || ch === '$';
}

/**
 * Inspects how a namespace import (`import * as ns`) or CommonJS `const lib = require(...)`
 * binding is accessed inside a file. Non-computed member reads, object destructuring,
 * and qualified type references (`ns.Foo`) record individual property names; any other
 * value escape (`fn(ns)`, `{ ...ns }`, `ns[k]`, `typeof ns`) sets `escapesWhole = true`.
 */
function inspectNamespaceUsage(doc: Doc, localName: string): NamespaceUsage {
  const usedProps = new Set<string>();
  let escapesWhole = false;

  const readPatternProps = (pat: ObjectPattern): void => {
    for (const prop of pat.props) {
      if (prop.rest || prop.computed) {
        escapesWhole = true;
      } else if (prop.key?.kind === 'Ident') {
        usedProps.add(prop.key.name);
      } else if (prop.key?.kind === 'Literal' && prop.key.type === 'string') {
        usedProps.add(prop.key.raw.slice(1, -1));
      }
      // Visit default value expressions inside destructured properties
      if (prop.value.kind === 'AssignPattern') {
        visit(prop.value.right, prop.value);
      }
    }
  };

  const visit = (node: Node, parent?: Node): void => {
    if (escapesWhole) return;
    if (node.kind === 'ImportDecl') return;

    if (node.kind === 'VarDeclarator') {
      if (node.id.kind === 'Ident' && node.id.name === localName) {
        if (node.type) visit(node.type, node);
        if (node.init) visit(node.init, node);
        return;
      }
      if (node.id.kind === 'ObjectPattern' && node.init?.kind === 'Ident' && node.init.name === localName) {
        readPatternProps(node.id);
        if (node.type) visit(node.type, node);
        return;
      }
    }

    if (
      node.kind === 'Assign'
      && node.op === '='
      && node.left.kind === 'ObjectPattern'
      && node.right.kind === 'Ident'
      && node.right.name === localName
    ) {
      readPatternProps(node.left);
      return;
    }

    if (node.kind === 'Member' && !node.computed && node.object.kind === 'Ident' && node.object.name === localName) {
      if (node.property.kind === 'Ident') {
        usedProps.add(node.property.name);
      }
      return;
    }

    if (node.kind === 'TypeNode') {
      if (node.names.some((id) => id.name === localName)) {
        const text = node.text;
        let idx = text.indexOf(localName);
        while (idx >= 0) {
          const prev = idx > 0 ? text[idx - 1] : undefined;
          const afterIdx = idx + localName.length;
          const next = text[afterIdx];
          if (!isIdentChar(prev) && prev !== '.' && !isIdentChar(next)) {
            let p = afterIdx;
            while (p < text.length && (text[p] === ' ' || text[p] === '\t' || text[p] === '\r' || text[p] === '\n')) p++;
            if (text[p] === '.') {
              p++;
              while (p < text.length && (text[p] === ' ' || text[p] === '\t' || text[p] === '\r' || text[p] === '\n')) p++;
              const propStart = p;
              while (p < text.length && isIdentChar(text[p])) p++;
              if (p > propStart) {
                usedProps.add(text.slice(propStart, p));
              } else {
                escapesWhole = true;
              }
            } else {
              escapesWhole = true;
            }
          }
          idx = text.indexOf(localName, afterIdx);
        }
      }
      return;
    }

    if (node.kind === 'Ident' && node.name === localName) {
      // Skip non-reference identifier positions (property keys, member names, declarations)
      if (parent) {
        if (parent.kind === 'Member' && !parent.computed && parent.property === node) return;
        if (parent.kind === 'Prop' && !parent.computed && !parent.shorthand && parent.key === node) return;
        if (parent.kind === 'ObjectPatternProp' && !parent.computed && !parent.shorthand && parent.key === node) return;
        if (parent.kind === 'TypeMember' && parent.name === node) return;
        if (parent.kind === 'JsxAttr' && parent.name === node) return;
        if (parent.kind === 'ExportSpecifier' && parent.exported === node && parent.local !== node) return;
        if ((parent.kind === 'FieldDef' || parent.kind === 'MethodDef') && !parent.computed && parent.name === node) return;
        if ((parent.kind === 'FunctionDecl' || parent.kind === 'ClassDecl' || parent.kind === 'InterfaceDecl' || parent.kind === 'TypeAliasDecl' || parent.kind === 'EnumDecl') && parent.name === node) return;
      }
      escapesWhole = true;
      return;
    }

    eachChild(node, (child) => visit(child, node));
  };

  visit(doc.program);
  return { usedProps, escapesWhole };
}

function exportedNamesFor(file: FileInfo, sym: Sym): string[] {
  const clauseNames = file.exports
    .filter((e) => !e.specifier && e.local === sym.name)
    .map((e) => e.exported);
  const out = new Set<string>(clauseNames);
  if (sym.isDefaultExport || sym.name === 'default') {
    out.add('default');
  } else if (!sym.exportClauseOnly) {
    out.add(sym.name);
  }
  if (out.size === 0) out.add(sym.name);
  return [...out];
}

export async function findWorkspaceUnused(
  host: UnusedAnalysisHost,
  options: WorkspaceUnusedOptions = {},
): Promise<WorkspaceUnusedResult> {
  const includeExports = options.includeExports !== false;
  const includeFiles = options.includeFiles !== false && !options.fileUri;
  const includeLocal = options.includeLocal !== false;
  const ignoreTests = options.ignoreTests === true;
  const limit = Math.max(1, Math.min(Math.floor(options.limit ?? 100), 500));
  const signal = options.signal;

  const entryPaths = new Set((host.packageEntryPaths?.() ?? []).map((p) => normalizeRel(p).toLowerCase()));
  const isPackageEntry = (relPath: string): boolean => {
    const norm = normalizeRel(relPath).toLowerCase();
    return entryPaths.has(norm);
  };
  const isPublicEntryFile = (info: FileInfo): boolean => {
    const rel = normalizeRel(info.relPath);
    if (isPackageEntry(rel) || COMMON_ENTRY_RE.test(rel) || FRAMEWORK_ROUTE_RE.test(rel) || CONFIG_FILE_RE.test(rel)) {
      return true;
    }
    const ctrlId = stimulusIdentifier(rel);
    return Boolean(ctrlId && host.stimulusControllerRefs(ctrlId).length > 0);
  };

  // Precompute incoming module reference graph (static imports, re-exports, side-effect/dynamic/require refs)
  // in a single O(files * imports) pass.
  const referencedUris = new Set<string>();
  const prodReferencedUris = new Set<string>();
  const namedImporters = new Map<string, Map<string, { from: string; isTest: boolean }[]>>();
  const defaultImporters = new Map<string, { from: string; local: string; isTest: boolean }[]>();
  const namespaceImporters = new Map<string, { from: string; local: string; isTest: boolean }[]>();
  const dynamicImporters = new Map<string, { from: string; isTest: boolean }[]>();
  const reExportEdges = new Map<string, { from: string; local: string; exported: string; isTest: boolean }[]>();

  const pushMapList = <V>(map: Map<string, V[]>, key: string, value: V): void => {
    let list = map.get(key);
    if (!list) map.set(key, list = []);
    list.push(value);
  };

  for (const file of host.index.files.values()) {
    if (host.isStub(file.uri)) continue;
    const isTestF = isTestFilePath(normalizeRel(file.relPath));

    for (const imp of file.imports) {
      for (const target of host.index.resolveModule(file, imp.specifier)) {
        if (target.uri === file.uri) continue;
        referencedUris.add(target.uri);
        if (!isTestF) prodReferencedUris.add(target.uri);

        if (imp.imported === '*') {
          pushMapList(namespaceImporters, target.uri, { from: file.uri, local: imp.local, isTest: isTestF });
        } else if (imp.imported === 'default') {
          pushMapList(defaultImporters, target.uri, { from: file.uri, local: imp.local, isTest: isTestF });
          if (imp.isRequire) {
            pushMapList(namespaceImporters, target.uri, { from: file.uri, local: imp.local, isTest: isTestF });
          }
        } else {
          let byName = namedImporters.get(target.uri);
          if (!byName) namedImporters.set(target.uri, byName = new Map());
          pushMapList(byName, imp.imported, { from: file.uri, isTest: isTestF });
        }
      }
    }

    for (const exp of file.exports) {
      if (!exp.specifier) continue;
      for (const target of host.index.resolveModule(file, exp.specifier)) {
        if (target.uri === file.uri) continue;
        referencedUris.add(target.uri);
        if (!isTestF) prodReferencedUris.add(target.uri);
        pushMapList(reExportEdges, target.uri, {
          from: file.uri,
          local: exp.local,
          exported: exp.exported,
          isTest: isTestF,
        });
      }
    }

    if (file.moduleRefs) {
      for (const ref of file.moduleRefs) {
        for (const target of host.index.resolveModule(file, ref.specifier)) {
          if (target.uri === file.uri) continue;
          referencedUris.add(target.uri);
          if (!isTestF) prodReferencedUris.add(target.uri);
          if (ref.kind === 'dynamic' || ref.kind === 'require') {
            pushMapList(dynamicImporters, target.uri, { from: file.uri, isTest: isTestF });
          }
        }
      }
    }
  }

  const targetFiles = options.fileUri
    ? [host.index.files.get(options.fileUri)].filter((f): f is NonNullable<typeof f> => Boolean(f && !host.isStub(f.uri) && !f.isDts))
    : [...host.index.files.values()].filter((f) => !host.isStub(f.uri) && !f.isDts);

  const deadExports: UnusedExportItem[] = [];
  const testOnlyExports: UnusedExportItem[] = [];
  const internalOnlyExports: UnusedExportItem[] = [];
  const unreferencedFiles: UnreferencedFileItem[] = [];
  const localIssues: UnusedLocalItem[] = [];
  let totalExports = 0;
  let totalFiles = 0;
  let totalLocal = 0;
  let filesScanned = 0;

  // Bounded parsed-doc cache within this scan to avoid re-parsing hot files without unbounded RAM growth.
  const docCache = new Map<string, Doc | undefined>();
  const getDoc = async (uri: string): Promise<Doc | undefined> => {
    if (docCache.has(uri)) return docCache.get(uri);
    const d = await host.docAt(uri);
    if (docCache.size >= 256) docCache.clear();
    docCache.set(uri, d);
    return d;
  };

  // Cached namespace-member usage per `(fromUri, localName)` so multi-export files inspect each importer once.
  const nsUsageCache = new Map<string, NamespaceUsage>();
  const getNamespaceUsage = async (fromUri: string, localName: string): Promise<NamespaceUsage> => {
    const key = `${fromUri}\0${localName}`;
    const cached = nsUsageCache.get(key);
    if (cached) return cached;
    const fromDoc = await getDoc(fromUri);
    const usage: NamespaceUsage = fromDoc
      ? inspectNamespaceUsage(fromDoc, localName)
      : { usedProps: new Set(), escapesWhole: true };
    if (nsUsageCache.size >= 512) nsUsageCache.clear();
    nsUsageCache.set(key, usage);
    return usage;
  };

  /**
   * Classifies whether `(startUri, exportedName)` is consumed by production code,
   * only by test code, or completely unused across the import and transitive
   * re-export graph.
   */
  const classifyExportUsage = async (
    startUri: string,
    exportedName: string,
  ): Promise<'prod' | 'test-only' | 'unused'> => {
    let usedInProd = false;
    let usedInTest = false;
    const mark = (isTest: boolean): void => {
      if (isTest) usedInTest = true;
      else usedInProd = true;
    };

    const visited = new Set<string>();
    const queue: { uri: string; name: string }[] = [{ uri: startUri, name: exportedName }];
    visited.add(`${startUri}\0${exportedName}`);

    while (queue.length > 0) {
      const cur = queue.shift()!;

      // If this export was transitively re-exported by a public entry point, it is live public API.
      if (cur.uri !== startUri) {
        const curInfo = host.index.files.get(cur.uri);
        if (curInfo && isPublicEntryFile(curInfo)) return 'prod';
      }

      // Direct named / default imports
      if (cur.name === 'default') {
        const defs = defaultImporters.get(cur.uri);
        if (defs) {
          for (const imp of defs) mark(imp.isTest);
        }
        const namedDef = namedImporters.get(cur.uri)?.get('default');
        if (namedDef) {
          for (const imp of namedDef) mark(imp.isTest);
        }
      } else {
        const named = namedImporters.get(cur.uri)?.get(cur.name);
        if (named) {
          for (const imp of named) mark(imp.isTest);
        }
      }
      if (usedInProd) return 'prod';

      // Dynamic `import('./mod')` or standalone `require('./mod')` (conservative: keeps exports live)
      const dyn = dynamicImporters.get(cur.uri);
      if (dyn) {
        for (const imp of dyn) mark(imp.isTest);
        if (usedInProd) return 'prod';
      }

      // Namespace imports (`import * as ns`) and CJS `const lib = require('./mod')`
      const nsList = namespaceImporters.get(cur.uri);
      if (nsList) {
        for (const imp of nsList) {
          if (imp.isTest && usedInTest) continue;
          const usage = await getNamespaceUsage(imp.from, imp.local);
          if (usage.escapesWhole || usage.usedProps.has(cur.name)) {
            mark(imp.isTest);
            if (usedInProd) return 'prod';
          }
        }
      }

      // Transitive re-exports (`export *`, `export * as ns`, `export { a as b }`)
      const reExps = reExportEdges.get(cur.uri);
      if (reExps) {
        for (const edge of reExps) {
          let nextName: string | undefined;
          if (edge.local === '*' && edge.exported === '*') {
            if (cur.name !== 'default') nextName = cur.name;
          } else if (edge.local === '*' && edge.exported !== '*') {
            nextName = edge.exported;
          } else if (edge.local === cur.name) {
            nextName = edge.exported;
          }
          if (!nextName) continue;
          const key = `${edge.from}\0${nextName}`;
          if (!visited.has(key)) {
            visited.add(key);
            queue.push({ uri: edge.from, name: nextName });
          }
        }
      }
    }

    return usedInProd ? 'prod' : usedInTest ? 'test-only' : 'unused';
  };

  const buildUnusedExports = (): UnusedExportItem[] =>
    [...deadExports, ...testOnlyExports, ...internalOnlyExports].slice(0, limit);

  for (const file of targetFiles) {
    if (signal?.aborted) {
      return {
        filesScanned,
        totals: { exports: totalExports, files: totalFiles, local: totalLocal },
        truncated: false,
        unusedExports: buildUnusedExports(),
        unreferencedFiles,
        localIssues,
        cancelled: true,
      };
    }

    filesScanned++;
    const rel = normalizeRel(file.relPath);
    const isTest = isTestFilePath(rel);
    const isConfig = CONFIG_FILE_RE.test(rel);
    const isRoute = FRAMEWORK_ROUTE_RE.test(rel);
    const isEntry = isPackageEntry(rel);
    const ctrlId = stimulusIdentifier(rel);
    const hasStimulusTemplate = Boolean(ctrlId && host.stimulusControllerRefs(ctrlId).length > 0);

    // 1. Unreferenced (orphan) files
    const isReferenced = ignoreTests ? prodReferencedUris.has(file.uri) : referencedUris.has(file.uri);
    if (
      includeFiles
      && !isTest
      && !isConfig
      && !isRoute
      && !isEntry
      && !COMMON_ENTRY_RE.test(rel)
      && !hasStimulusTemplate
      && !isReferenced
    ) {
      totalFiles++;
      if (unreferencedFiles.length < limit) {
        const text = await host.textAt(file.uri);
        const lines = text ? buildLineStarts(text.src).length : 0;
        const onlyInTests = ignoreTests && referencedUris.has(file.uri);
        unreferencedFiles.push({
          file: host.displayPath(file.uri),
          symbols: file.symbols.length,
          lines,
          ...(onlyInTests ? { usedOnlyInTests: true } : {}),
        });
      }
    }

    // 2. Unused exports
    if (includeExports && !isTest && !isConfig && !isRoute && !isEntry && !hasStimulusTemplate) {
      const exportedSyms = file.symbols.filter((s) => s.exported && !s.name.startsWith('_'));
      if (exportedSyms.length > 0) {
        let ownDoc: Doc | undefined;
        let ownStarts: number[] | undefined;

        for (const sym of exportedSyms) {
          if (signal?.aborted) {
            return {
              filesScanned,
              totals: { exports: totalExports, files: totalFiles, local: totalLocal },
              truncated: false,
              unusedExports: buildUnusedExports(),
              unreferencedFiles,
              localIssues,
              cancelled: true,
            };
          }

          const exportedNames = exportedNamesFor(file, sym);
          let bestUsage: 'prod' | 'test-only' | 'unused' = 'unused';
          for (const expName of exportedNames) {
            const u = await classifyExportUsage(file.uri, expName);
            if (u === 'prod') {
              bestUsage = 'prod';
              break;
            }
            if (u === 'test-only') bestUsage = 'test-only';
          }

          const report = bestUsage === 'unused' || (ignoreTests && bestUsage === 'test-only');
          if (report) {
            totalExports++;
            const usedOnlyInTests = bestUsage === 'test-only';
            if (deadExports.length < limit || testOnlyExports.length < limit || internalOnlyExports.length < limit) {
              ownDoc ??= await getDoc(file.uri);
              if (ownDoc) {
                ownStarts ??= buildLineStarts(ownDoc.src);
                const ownRefs = sym.name === 'default'
                  ? []
                  : host.service.referencesInDoc(ownDoc, sym.name).filter((r) => {
                      if (r.start === sym.nameStart && r.end === sym.nameEnd) return false;
                      const rPath = pathAt(ownDoc!.program, r.start);
                      const parent = rPath.length >= 2 ? rPath[rPath.length - 2] : undefined;
                      if (parent?.kind === 'ExportSpecifier') return false;
                      if (parent?.kind === 'ExportDecl' && parent.exportKind === 'default') return false;
                      return true;
                    });
                const usedInternally = ownRefs.length > 0;
                const bucket = usedOnlyInTests
                  ? testOnlyExports
                  : usedInternally
                    ? internalOnlyExports
                    : deadExports;
                if (bucket.length < limit) {
                  const pos = offsetToLineCol(ownStarts, sym.nameStart);
                  const displayName = exportedNames.length === 1 && exportedNames[0] !== 'default'
                    ? exportedNames[0]
                    : sym.name;
                  bucket.push({
                    name: displayName,
                    fqn: sym.fqn,
                    kind: sym.kind,
                    file: host.displayPath(file.uri),
                    ...pos,
                    usedInternally,
                    ...(usedOnlyInTests ? { usedOnlyInTests: true } : {}),
                  });
                }
              }
            }
          }
        }
      }
    }

    // 3. Single-file dead / unused diagnostics
    if (includeLocal) {
      const doc = await getDoc(file.uri);
      if (doc && doc.errors.length === 0 && !doc.tooDeep) {
        const probs = runChecks(doc, host.service).filter((p) => UNUSED_DIAGNOSTIC_CODES.has(p.code));
        if (probs.length > 0) {
          const starts = buildLineStarts(doc.src);
          const display = host.displayPath(file.uri);
          for (const p of probs) {
            totalLocal++;
            if (localIssues.length < limit) {
              const pos = offsetToLineCol(starts, p.start);
              localIssues.push({
                file: display,
                ...pos,
                code: p.code,
                message: p.message,
              });
            }
          }
        }
      }
    }
  }

  const unusedExports = buildUnusedExports();
  return {
    filesScanned,
    totals: {
      exports: totalExports,
      files: totalFiles,
      local: totalLocal,
    },
    truncated: totalExports > unusedExports.length
      || totalFiles > unreferencedFiles.length
      || totalLocal > localIssues.length,
    unusedExports,
    unreferencedFiles,
    localIssues,
  };
}
