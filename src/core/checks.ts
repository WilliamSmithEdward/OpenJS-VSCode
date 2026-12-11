/**
 * Conservative semantic diagnostics for JavaScript & TypeScript.
 *
 * Every rule follows "say nothing rather than guess" and supports inline
 * suppression via `// openjs-ignore [code]` and `// openjs-ignore-next-line [code]`.
 */
import { walkWithPath, type Span, type Stmt } from './ast';
import type { Doc, Service } from './service';

export type ProblemSeverity = 'error' | 'warning' | 'information' | 'hint';
export type ProblemTag = 'unnecessary' | 'deprecated';

export interface Problem extends Span {
  code: string;
  message: string;
  severity: ProblemSeverity;
  tag?: ProblemTag;
}

function buildLineStarts(src: string): number[] {
  const starts = [0];
  for (let i = src.indexOf('\n'); i >= 0; i = src.indexOf('\n', i + 1)) {
    starts.push(i + 1);
  }
  return starts;
}

function lineAtOffset(starts: readonly number[], offset: number): number {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid] <= offset) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

function ignoredMap(doc: Doc, lineStarts: readonly number[]): Map<number, Set<string> | true> {
  const map = new Map<number, Set<string> | true>();
  for (const c of doc.comments) {
    if (c.kind !== 'line') continue;
    const m = /^\/\/\s*openjs-ignore(-next-line)?(?:\s+(.*))?$/i.exec(c.text.trim());
    if (!m) continue;
    const targetLine = lineAtOffset(lineStarts, c.start) + (m[1] ? 1 : 0);
    const codes = (m[2] ?? '').trim().split(/[\s,]+/).filter(Boolean);
    if (codes.length === 0) {
      map.set(targetLine, true);
    } else {
      const existing = map.get(targetLine);
      if (existing !== true) {
        const set = existing ?? new Set<string>();
        for (const code of codes) set.add(code);
        map.set(targetLine, set);
      }
    }
  }
  return map;
}

export function check(doc: Doc, service: Service): Problem[] {
  if (doc.errors.length > 0 || doc.tooDeep || doc.info.isDts) return [];

  const raw: Problem[] = [];
  const hasIgnoreComment = doc.comments.some((c) => c.kind === 'line' && c.text.includes('openjs-ignore'));
  const lineStarts = hasIgnoreComment ? buildLineStarts(doc.src) : undefined;
  const ignored = lineStarts ? ignoredMap(doc, lineStarts) : undefined;

  // Count all identifier occurrences once (O(n)) for unused-import & unused-variable
  const identCounts = new Map<string, number>();
  const exportedNames = new Set(doc.info.symbols.filter((s) => s.exported).map((s) => s.name));
  walkWithPath(doc.program, (node) => {
    if (node.kind === 'Ident' && node.name) {
      identCounts.set(node.name, (identCounts.get(node.name) ?? 0) + 1);
    }
  });

  // 1. Unused imports
  for (const imp of doc.info.imports) {
    if (imp.local.startsWith('_')) continue;
    // The import binding itself is 1 Ident occurrence.
    if ((identCounts.get(imp.local) ?? 0) <= 1) {
      raw.push({
        code: 'unused-import',
        message: `'${imp.local}' is imported but never used`,
        severity: 'hint',
        tag: 'unnecessary',
        start: imp.start,
        end: imp.end,
      });
    }
  }

  // 2. Walk statements and expressions
  const checkStmtList = (stmts: readonly Stmt[]): void => {
    let terminated = false;
    for (const stmt of stmts) {
      if (terminated) {
        // Hoisted function declarations are still reachable.
        if (stmt.kind !== 'FunctionDecl' && stmt.kind !== 'TypeAliasDecl' && stmt.kind !== 'InterfaceDecl') {
          raw.push({
            code: 'unreachable',
            message: 'Unreachable code detected',
            severity: 'hint',
            tag: 'unnecessary',
            start: stmt.start,
            end: stmt.end,
          });
        }
        break;
      }
      if (stmt.kind === 'Return' || stmt.kind === 'Throw' || stmt.kind === 'Break' || stmt.kind === 'Continue') {
        terminated = true;
      }
    }
  };

  walkWithPath(doc.program, (node, path) => {
    if (node.kind === 'Block' || node.kind === 'Program') {
      checkStmtList(node.body);
    } else if (node.kind === 'SwitchCase') {
      checkStmtList(node.consequent);
    } else if (node.kind === 'Switch') {
      const seenCases = new Set<string>();
      for (const c of node.cases) {
        if (c.test?.kind === 'Literal') {
          const norm = c.test.type === 'string' ? c.test.raw.slice(1, -1) : c.test.raw;
          const key = `${c.test.type}:${norm}`;
          if (seenCases.has(key)) {
            raw.push({
              code: 'duplicate-case',
              message: `Duplicate case label ${c.test.raw}`,
              severity: 'warning',
              start: c.test.start,
              end: c.test.end,
            });
          } else {
            seenCases.add(key);
          }
        }
      }
    }

    // 3. Duplicate object literal keys
    if (node.kind === 'Object') {
      const seenKeys = new Set<string>();
      for (const prop of node.props) {
        if (prop.propKind !== 'init' && prop.propKind !== 'method') continue;
        if (prop.computed || !prop.key) continue;
        const keyName = prop.key.kind === 'Ident'
          ? prop.key.name
          : prop.key.kind === 'Literal' && (prop.key.type === 'string' || prop.key.type === 'number')
            ? prop.key.raw.replace(/^['"]|['"]$/g, '')
            : undefined;
        if (!keyName) continue;
        if (seenKeys.has(keyName)) {
          raw.push({
            code: 'duplicate-key',
            message: `Duplicate property '${keyName}' in object literal`,
            severity: 'warning',
            start: prop.key.start,
            end: prop.key.end,
          });
        } else {
          seenKeys.add(keyName);
        }
      }
    }

    // 4. Self-comparison (`x === x`, `x !== x`)
    if (node.kind === 'Binary' && (node.op === '===' || node.op === '!==' || node.op === '==' || node.op === '!=')) {
      if (node.left.kind === 'Ident' && node.right.kind === 'Ident' && node.left.name === node.right.name) {
        raw.push({
          code: 'self-compare',
          message: `Comparing '${node.left.name}' to itself`,
          severity: 'warning',
          start: node.start,
          end: node.end,
        });
      }
    }

    // 5. Call argument count checks (only for direct non-spread calls to known functions)
    if (node.kind === 'Call' && node.callee.kind === 'Ident' && !node.args.some((a) => a.kind === 'Spread')) {
      const syms = service.resolveName(doc, node.callee.name);
      // Only check when there is a single non-overloaded declaration
      if (syms.length === 1 && syms[0].params) {
        const params = syms[0].params.filter((p) => p.name !== 'this');
        const hasRest = params.some((p) => p.rest);
        const minArgs = params.filter((p) => !p.optional && !p.rest && !p.hasDefault).length;
        if (node.args.length < minArgs) {
          raw.push({
            code: 'too-few-arguments',
            message: `Expected at least ${minArgs} argument${minArgs === 1 ? '' : 's'}, but got ${node.args.length}`,
            severity: 'error',
            start: node.start,
            end: node.end,
          });
        } else if (!hasRest && node.args.length > params.length) {
          raw.push({
            code: 'too-many-arguments',
            message: `Expected at most ${params.length} argument${params.length === 1 ? '' : 's'}, but got ${node.args.length}`,
            severity: 'error',
            start: node.start,
            end: node.end,
          });
        }
      }
    }

    // 6. Deprecated symbol usage (O(1) pre-filtered via `index.hasDeprecatedName`)
    if (node.kind === 'Ident' && node.name && service.index.hasDeprecatedName(node.name)) {
      const resolved = service.resolve(doc, node.start, false, path);
      const sym = resolved?.syms[0];
      if (sym?.deprecated && !(sym.uri === doc.uri && sym.nameStart === node.start)) {
        raw.push({
          code: 'deprecated',
          message: `'${sym.name}' is deprecated`,
          severity: 'hint',
          tag: 'deprecated',
          start: node.start,
          end: node.end,
        });
      }
    }

    // 7. Unused local variable (non-exported simple `const`/`let` with scalar initializer)
    if (node.kind === 'VarDecl' && !node.declare) {
      for (const d of node.decls) {
        if (d.id.kind === 'Ident' && d.id.name && !d.id.name.startsWith('_')) {
          const varName = d.id.name;
          if (!exportedNames.has(varName) && d.init?.kind === 'Literal' && (identCounts.get(varName) ?? 0) <= 1) {
            raw.push({
              code: 'unused-variable',
              message: `'${varName}' is declared but its value is never read`,
              severity: 'hint',
              tag: 'unnecessary',
              start: d.id.start,
              end: d.id.end,
            });
          }
        }
      }
    }
  });

  // Filter out ignored lines
  if (!ignored || ignored.size === 0 || !lineStarts) return raw;
  return raw.filter((p) => {
    const rule = ignored.get(lineAtOffset(lineStarts, p.start));
    if (!rule) return true;
    if (rule === true) return false;
    return !rule.has(p.code);
  });
}
