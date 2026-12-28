/**
 * Lightweight glob-to-RegExp, `tsconfig.json` `exclude`, and `.gitignore`
 * matchers for workspace indexing and diagnostics.
 */

function globBody(glob: string): string {
  const normalized = glob.replace(/\\/g, '/');
  let out = '';
  for (let i = 0; i < normalized.length; i++) {
    const ch = normalized[i];
    if (ch === '*') {
      if (normalized[i + 1] === '*') {
        if (normalized[i + 2] === '/') {
          out += '(?:.*/)?';
          i += 2;
        } else {
          out += '.*';
          i += 1;
        }
      } else {
        out += '[^/]*';
      }
    } else if (ch === '?') {
      out += '[^/]';
    } else if (ch === '{') {
      const close = normalized.indexOf('}', i + 1);
      if (close > i) {
        const alts = normalized.slice(i + 1, close).split(',').map((a) => a.replace(/[.+^$()|[\]\\]/g, '\\$&'));
        out += `(?:${alts.join('|')})`;
        i = close;
      } else {
        out += '\\{';
      }
    } else if (/[.+^$()|[\]\\]/.test(ch)) {
      out += `\\${ch}`;
    } else {
      out += ch;
    }
  }
  return out;
}

export function globToRegExp(glob: string): RegExp {
  return new RegExp(`^${globBody(glob)}$`, 'i');
}

export function matchesAny(relativePath: string, patterns: readonly RegExp[]): boolean {
  const normalized = relativePath.replace(/\\/g, '/').replace(/^\/+/, '');
  return patterns.some((re) => re.test(normalized));
}

/**
 * Compiles `tsconfig.json` / `jsconfig.json` `exclude` entries and optional
 * `compilerOptions.outDir` into RegExps matching both the target path and any
 * descendant files inside it.
 */
export function tsExcludeToRegExps(patterns: readonly string[], outDir?: string): RegExp[] {
  const all = outDir ? [...patterns, outDir] : [...patterns];
  const out: RegExp[] = [];
  for (const raw of all) {
    const cleaned = raw.trim().replace(/\\/g, '/').replace(/^(?:\.\/|\/)+/, '').replace(/\/+$/, '');
    if (!cleaned) continue;
    const body = globBody(cleaned);
    out.push(new RegExp(`^${body}(?:/.*)?$`, 'i'));
  }
  return out;
}

export interface GitIgnoreRule {
  re: RegExp;
  negated: boolean;
}

/**
 * Parses a `.gitignore` (or `.git/info/exclude`) file into ordered matcher
 * rules supporting comments, trailing spaces, anchored paths, unanchored names,
 * wildcards, directory-only patterns, and `!` negations.
 */
export function parseGitIgnore(src: string): GitIgnoreRule[] {
  const rules: GitIgnoreRule[] = [];
  for (const rawLine of src.split(/\r?\n/)) {
    // Strip unescaped trailing spaces
    let line = rawLine;
    while (line.endsWith(' ') && !line.endsWith('\\ ')) {
      line = line.slice(0, -1);
    }
    if (!line || line.startsWith('#')) continue;

    let negated = false;
    if (line.startsWith('!')) {
      negated = true;
      line = line.slice(1);
    }
    if (line.startsWith('\\#') || line.startsWith('\\!')) {
      line = line.slice(1);
    }
    line = line.replace(/\\ /g, ' ').replace(/\\/g, '/');
    if (!line) continue;

    if (line.endsWith('/')) {
      line = line.slice(0, -1);
    }
    if (!line) continue;

    let anchored = false;
    if (line.startsWith('/')) {
      anchored = true;
      line = line.slice(1);
    } else if (line.startsWith('./')) {
      anchored = true;
      line = line.slice(2);
    } else if (line.includes('/')) {
      anchored = true;
    }
    if (!line) continue;

    const body = globBody(line);
    const pattern = anchored ? `^${body}(?:/.*)?$` : `(?:^|.*/)${body}(?:/.*)?$`;
    rules.push({ re: new RegExp(pattern, 'i'), negated });
  }
  return rules;
}

/** Evaluates ordered `.gitignore` rules against a workspace-relative path (last matching rule wins). */
export function isGitIgnored(relativePath: string, rules: readonly GitIgnoreRule[]): boolean {
  if (rules.length === 0) return false;
  const normalized = relativePath.replace(/\\/g, '/').replace(/^\/+/, '');
  let ignored = false;
  for (const rule of rules) {
    if (rule.re.test(normalized)) {
      ignored = !rule.negated;
    }
  }
  return ignored;
}
