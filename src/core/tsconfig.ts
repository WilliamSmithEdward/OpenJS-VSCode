/**
 * JSONC parser and `tsconfig.json` / `jsconfig.json` configuration reader.
 *
 * Strips comments and trailing commas safely (never corrupting strings) and
 * resolves TypeScript `baseUrl` / `paths` aliases and relative specifiers.
 */

export interface TsConfig {
  target?: string;
  baseUrl?: string;
  paths?: Record<string, string[]>;
  strict?: boolean;
  jsx?: string;
  outDir?: string;
  exclude?: string[];
}

/** Strips `//`, `/* ... *\/` comments and trailing commas from JSONC text. */
export function stripJsonComments(src: string): string {
  let out = '';
  let i = 0;
  const len = src.length;
  while (i < len) {
    const ch = src.charCodeAt(i);
    if (ch === 34) { // "string"
      const start = i;
      i++;
      while (i < len) {
        const c = src.charCodeAt(i);
        if (c === 92) {
          i += 2;
          continue;
        }
        if (c === 34) {
          i++;
          break;
        }
        i++;
      }
      out += src.slice(start, i);
      continue;
    }
    if (ch === 47 && i + 1 < len) {
      const next = src.charCodeAt(i + 1);
      if (next === 47) {
        i += 2;
        while (i < len && src.charCodeAt(i) !== 10 && src.charCodeAt(i) !== 13) i++;
        continue;
      }
      if (next === 42) {
        i += 2;
        while (i < len && !(src.charCodeAt(i) === 42 && i + 1 < len && src.charCodeAt(i + 1) === 47)) i++;
        i += 2;
        continue;
      }
    }
    out += src[i++];
  }
  // Remove trailing commas before `}` or `]`
  return out.replace(/,(\s*[}\]])/g, '$1');
}

export function parseTsConfig(src: string): TsConfig {
  try {
    const raw = JSON.parse(stripJsonComments(src)) as {
      compilerOptions?: {
        target?: string;
        baseUrl?: string;
        paths?: Record<string, string[]>;
        strict?: boolean;
        jsx?: string;
        outDir?: string;
      };
      exclude?: unknown;
    };
    const co = raw.compilerOptions ?? {};
    const exclude = Array.isArray(raw.exclude)
      ? raw.exclude.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
      : undefined;
    return {
      target: typeof co.target === 'string' ? co.target : undefined,
      baseUrl: typeof co.baseUrl === 'string' ? co.baseUrl : undefined,
      paths: co.paths && typeof co.paths === 'object' ? co.paths : undefined,
      strict: typeof co.strict === 'boolean' ? co.strict : undefined,
      jsx: typeof co.jsx === 'string' ? co.jsx : undefined,
      outDir: typeof co.outDir === 'string' && co.outDir.trim() ? co.outDir.trim() : undefined,
      exclude: exclude && exclude.length > 0 ? exclude : undefined,
    };
  } catch {
    return {};
  }
}

/** Normalizes a workspace-relative path to a POSIX module path without extension. */
export function normalizeModulePath(relPath: string): string {
  const posix = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
  return posix
    .replace(/\.d\.[cm]?ts$/i, '')
    .replace(/\.[cm]?[jt]sx?$/i, '')
    .replace(/\/index$/i, '');
}

/**
 * Resolves an import specifier (`./utils`, `../models/user`, `@/api/client`)
 * from `fromModule` (POSIX path without extension) against optional `tsconfig`
 * `paths` / `baseUrl`, returning candidate normalized module keys in priority order.
 */
export function resolveSpecifierCandidates(
  fromRelPath: string,
  specifier: string,
  tsconfig?: TsConfig,
): string[] {
  const cleanSpec = specifier.replace(/\.[cm]?[jt]sx?$/i, '');
  const candidates: string[] = [];

  if (cleanSpec.startsWith('.')) {
    const posixFrom = fromRelPath.replace(/\\/g, '/');
    const lastSlash = posixFrom.lastIndexOf('/');
    const fromDir = lastSlash >= 0 ? posixFrom.slice(0, lastSlash) : '';
    const parts = (fromDir ? `${fromDir}/${cleanSpec}` : cleanSpec).split('/');
    const stack: string[] = [];
    for (const part of parts) {
      if (!part || part === '.') continue;
      if (part === '..') stack.pop();
      else stack.push(part);
    }
    const joined = stack.join('/');
    if (joined) {
      candidates.push(joined);
      if (/\/index$/i.test(joined)) {
        candidates.push(joined.replace(/\/index$/i, ''));
      } else {
        candidates.push(`${joined}/index`);
      }
    } else {
      candidates.push('index');
    }
    return candidates;
  }

  // TypeScript `paths` mapping
  if (tsconfig?.paths) {
    const basePrefix = tsconfig.baseUrl && tsconfig.baseUrl !== '.' ? `${tsconfig.baseUrl.replace(/^\.\/|\/$/g, '')}/` : '';
    for (const [pattern, targets] of Object.entries(tsconfig.paths)) {
      const star = pattern.indexOf('*');
      if (star === -1) {
        if (cleanSpec === pattern) {
          for (const t of targets) {
            const norm = normalizeModulePath(`${basePrefix}${t.replace(/^\.\//, '')}`);
            candidates.push(norm);
          }
        }
      } else {
        const prefix = pattern.slice(0, star);
        const suffix = pattern.slice(star + 1);
        if (cleanSpec.startsWith(prefix) && cleanSpec.endsWith(suffix)) {
          const matched = cleanSpec.slice(prefix.length, cleanSpec.length - suffix.length);
          for (const t of targets) {
            const replaced = t.split('*').join(matched).replace(/^\.\//, '');
            candidates.push(normalizeModulePath(`${basePrefix}${replaced}`));
          }
        }
      }
    }
  }

  if (tsconfig?.baseUrl) {
    const basePrefix = tsconfig.baseUrl === '.' ? '' : `${tsconfig.baseUrl.replace(/^\.\/|\/$/g, '')}/`;
    candidates.push(normalizeModulePath(`${basePrefix}${cleanSpec}`));
  }

  // Bare package / node built-in specifier (e.g. `node:fs`, `fs`, `react`)
  candidates.push(cleanSpec);
  if (cleanSpec.startsWith('node:')) {
    candidates.push(cleanSpec.slice(5));
  } else {
    candidates.push(`node:${cleanSpec}`);
  }
  return candidates;
}

const EXPORT_TYPE_CONDITIONS = ['types', 'import', 'default', 'require', 'node', 'browser'] as const;

function extractConditionalTypes(node: unknown, depth: number): string | undefined {
  if (depth > 4 || !node || typeof node !== 'object' || Array.isArray(node)) return undefined;
  const obj = node as Record<string, unknown>;
  if (typeof obj.types === 'string' && obj.types) return obj.types;
  for (const key of EXPORT_TYPE_CONDITIONS) {
    if (key === 'types') continue;
    const child = obj[key];
    if (child && typeof child === 'object') {
      const found = extractConditionalTypes(child, depth + 1);
      if (found) return found;
    }
  }
  return undefined;
}

/**
 * Extracts the root `.d.ts` entry path from a dependency's `package.json`,
 * supporting `types`, `typings`, and flat or nested conditional `exports` maps
 * (e.g. `exports['.'].import.types`, `exports['.'].default.types`, `exports.types`).
 */
export function extractPackageTypesEntry(pkg: {
  types?: unknown;
  typings?: unknown;
  exports?: unknown;
}): string | undefined {
  if (typeof pkg.types === 'string' && pkg.types) return pkg.types;
  if (typeof pkg.typings === 'string' && pkg.typings) return pkg.typings;
  if (!pkg.exports || typeof pkg.exports !== 'object') return undefined;
  const exp = pkg.exports as Record<string, unknown>;
  const root = '.' in exp ? exp['.'] : exp;
  return extractConditionalTypes(root, 0);
}

/**
 * Finds `"scripts"` entries and their character offsets in a `package.json`
 * without breaking on `{}` braces or escaped quotes inside script values
 * (such as `eslint '**\/*.{js,ts}'`).
 */
export function findPackageJsonScripts(src: string): { name: string; offset: number }[] {
  const out: { name: string; offset: number }[] = [];
  const len = src.length;
  let i = 0;

  const skipWs = (): void => {
    while (i < len && (src.charCodeAt(i) <= 32)) i++;
  };
  const readString = (): { value: string; start: number } | undefined => {
    if (i >= len || src.charCodeAt(i) !== 34) return undefined;
    const start = i;
    i++;
    while (i < len) {
      const c = src.charCodeAt(i);
      if (c === 92) { i += 2; continue; }
      if (c === 34) {
        i++;
        try {
          return { value: JSON.parse(src.slice(start, i)) as string, start };
        } catch {
          return { value: src.slice(start + 1, i - 1), start };
        }
      }
      i++;
    }
    return undefined;
  };
  const skipValue = (): void => {
    skipWs();
    if (i >= len) return;
    const c = src.charCodeAt(i);
    if (c === 34) { readString(); return; }
    if (c === 123 || c === 91) {
      let depth = 0;
      while (i < len) {
        const ch = src.charCodeAt(i);
        if (ch === 34) { readString(); continue; }
        if (ch === 123 || ch === 91) depth++;
        else if (ch === 125 || ch === 93) {
          depth--;
          i++;
          if (depth === 0) return;
          continue;
        }
        i++;
      }
      return;
    }
    while (i < len && src[i] !== ',' && src[i] !== '}' && src[i] !== ']') i++;
  };

  skipWs();
  if (src[i] !== '{') return out;
  i++;
  while (i < len) {
    skipWs();
    if (src[i] === '}') break;
    if (src[i] === ',') { i++; continue; }
    const key = readString();
    if (!key) break;
    skipWs();
    if (src[i] !== ':') break;
    i++;
    skipWs();
    if (key.value === 'scripts' && src[i] === '{') {
      i++;
      while (i < len) {
        skipWs();
        if (src[i] === '}') return out;
        if (src[i] === ',') { i++; continue; }
        const scriptKey = readString();
        if (!scriptKey) return out;
        skipWs();
        if (src[i] !== ':') return out;
        i++;
        skipWs();
        const val = readString();
        if (val) {
          out.push({ name: scriptKey.value, offset: scriptKey.start });
        } else {
          skipValue();
        }
      }
      return out;
    }
    skipValue();
  }
  return out;
}
