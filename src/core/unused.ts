/**
 * Cross-file workspace dead-code analysis (unused exports, unreferenced files,
 * and single-file dead/unused diagnostics) with zero `vscode` imports.
 */
import { check as runChecks } from './checks';
import type { Index } from './index';
import type { Doc, Service } from './service';
import { stimulusIdentifier } from './stimulus';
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
}

export interface UnreferencedFileItem {
  file: string;
  symbols: number;
  lines: number;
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
export function extractPackageEntryPoints(pkgJsonText: string): string[] {
  const out = new Set<string>();
  let pkg: Record<string, unknown>;
  try {
    pkg = JSON.parse(pkgJsonText) as Record<string, unknown>;
  } catch {
    return [];
  }
  if (!pkg || typeof pkg !== 'object') return [];

  const add = (val: unknown): void => {
    if (typeof val !== 'string') return;
    const norm = normalizeRel(val);
    if (!norm || norm.includes('*')) return;
    out.add(norm);
    // Map common compiled outputs (`out/extension.js`, `dist/index.js`) to source counterparts (`src/...`).
    const mapped = norm.replace(/^(?:out|dist|build)\//, 'src/').replace(/\.([cm]?)js$/i, '.$1ts');
    if (mapped !== norm) out.add(mapped);
    const mappedJs = norm.replace(/^(?:out|dist|build)\//, 'src/');
    if (mappedJs !== norm) out.add(mappedJs);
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
      for (const m of cmd.matchAll(/(?:^|\s)(?:\.\/)?([\w./-]+\.[cm]?[jt]sx?)\b/g)) {
        add(m[1]);
      }
    }
  }
  return [...out];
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

export async function findWorkspaceUnused(
  host: UnusedAnalysisHost,
  options: WorkspaceUnusedOptions = {},
): Promise<WorkspaceUnusedResult> {
  const includeExports = options.includeExports !== false;
  const includeFiles = options.includeFiles !== false && !options.fileUri;
  const includeLocal = options.includeLocal !== false;
  const limit = Math.max(1, Math.min(Math.floor(options.limit ?? 100), 500));
  const signal = options.signal;

  const entryPaths = new Set((host.packageEntryPaths?.() ?? []).map((p) => normalizeRel(p).toLowerCase()));
  const isPackageEntry = (relPath: string): boolean => {
    const norm = normalizeRel(relPath).toLowerCase();
    return entryPaths.has(norm);
  };

  // Precompute incoming module reference set + re-export targets in one O(files * imports) pass.
  const referencedUris = new Set<string>();
  const defaultImporters = new Map<string, Set<string>>();
  const barrelReExporters = new Map<string, Set<string>>();

  for (const file of host.index.files.values()) {
    if (host.isStub(file.uri)) continue;
    for (const imp of file.imports) {
      for (const target of host.index.resolveModule(file, imp.specifier)) {
        if (target.uri === file.uri) continue;
        referencedUris.add(target.uri);
        if (imp.imported === 'default') {
          let set = defaultImporters.get(target.uri);
          if (!set) defaultImporters.set(target.uri, set = new Set());
          set.add(file.uri);
        }
      }
    }
    for (const exp of file.exports) {
      if (!exp.specifier) continue;
      for (const target of host.index.resolveModule(file, exp.specifier)) {
        if (target.uri === file.uri) continue;
        referencedUris.add(target.uri);
        if (exp.exported === '*' || exp.local === 'default') {
          let set = barrelReExporters.get(target.uri);
          if (!set) barrelReExporters.set(target.uri, set = new Set());
          set.add(file.uri);
        }
      }
    }
  }

  const targetFiles = options.fileUri
    ? [host.index.files.get(options.fileUri)].filter((f): f is NonNullable<typeof f> => Boolean(f && !host.isStub(f.uri) && !f.isDts))
    : [...host.index.files.values()].filter((f) => !host.isStub(f.uri) && !f.isDts);

  const deadExports: UnusedExportItem[] = [];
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

  for (const file of targetFiles) {
    if (signal?.aborted) {
      return {
        filesScanned,
        totals: { exports: totalExports, files: totalFiles, local: totalLocal },
        truncated: false,
        unusedExports: [...deadExports, ...internalOnlyExports].slice(0, limit),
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
    if (
      includeFiles
      && !isTest
      && !isConfig
      && !isRoute
      && !isEntry
      && !COMMON_ENTRY_RE.test(rel)
      && !hasStimulusTemplate
      && !referencedUris.has(file.uri)
    ) {
      totalFiles++;
      if (unreferencedFiles.length < limit) {
        const text = await host.textAt(file.uri);
        const lines = text ? buildLineStarts(text.src).length : 0;
        unreferencedFiles.push({
          file: host.displayPath(file.uri),
          symbols: file.symbols.length,
          lines,
        });
      }
    }

    // 2. Unused exports
    if (includeExports && !isTest && !isConfig && !isRoute && !isEntry && !hasStimulusTemplate) {
      const exportedSyms = file.symbols.filter((s) => s.exported && !s.name.startsWith('_'));
      const reExporters = barrelReExporters.get(file.uri);
      const reExportedByEntry = Boolean(
        reExporters && [...reExporters].some((u) => {
          const info = host.index.files.get(u);
          return info && (isPackageEntry(info.relPath) || COMMON_ENTRY_RE.test(normalizeRel(info.relPath)));
        }),
      );

      if (exportedSyms.length > 0 && !reExportedByEntry) {
        let ownDoc: Doc | undefined;
        let ownStarts: number[] | undefined;

        for (const sym of exportedSyms) {
          if (signal?.aborted) {
            return {
              filesScanned,
              totals: { exports: totalExports, files: totalFiles, local: totalLocal },
              truncated: false,
              unusedExports: [...deadExports, ...internalOnlyExports].slice(0, limit),
              unreferencedFiles,
              localIssues,
              cancelled: true,
            };
          }

          let usedExternally = false;
          if (sym.name === 'default' || sym.isDefaultExport) {
            if (defaultImporters.get(file.uri)?.size) {
              usedExternally = true;
            }
          }
          if (!usedExternally && sym.name !== 'default') {
            const candidates = host.candidateUris(sym.name);
            for (const candUri of candidates) {
              if (candUri === file.uri) continue;
              const candDoc = await getDoc(candUri);
              if (!candDoc) continue;
              if (host.service.referencesInDoc(candDoc, sym.name).length > 0) {
                usedExternally = true;
                break;
              }
            }
          }

          if (!usedExternally) {
            totalExports++;
            if (deadExports.length < limit || internalOnlyExports.length < limit) {
              ownDoc ??= await getDoc(file.uri);
              if (ownDoc) {
                ownStarts ??= buildLineStarts(ownDoc.src);
                const ownRefs = sym.name === 'default'
                  ? []
                  : host.service.referencesInDoc(ownDoc, sym.name)
                    .filter((r) => !(r.start === sym.nameStart && r.end === sym.nameEnd));
                const usedInternally = ownRefs.length > 0;
                const bucket = usedInternally ? internalOnlyExports : deadExports;
                if (bucket.length < limit) {
                  const pos = offsetToLineCol(ownStarts, sym.nameStart);
                  bucket.push({
                    name: sym.name,
                    fqn: sym.fqn,
                    kind: sym.kind,
                    file: host.displayPath(file.uri),
                    ...pos,
                    usedInternally,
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

  const unusedExports = [...deadExports, ...internalOnlyExports].slice(0, limit);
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
