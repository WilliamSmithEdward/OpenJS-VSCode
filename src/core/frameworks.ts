/**
 * Framework intelligence for JavaScript & TypeScript:
 * - Express / Fastify / Hono HTTP route registration (`app.get('/users', ...)`)
 * - `process.env.VAR_NAME` environment variable keys
 */
import { walk, type Program } from './ast';
import type { FrameworkKeyUse } from './symbols';

const HTTP_METHODS = new Set(['get', 'post', 'put', 'patch', 'delete', 'head', 'options', 'all', 'use']);

export function extractFrameworkKeys(program: Program): FrameworkKeyUse[] {
  const keys: FrameworkKeyUse[] = [];
  walk(program, (node) => {
    // Express / Fastify / Hono route registration: `app.get('/api/users', handler)`
    if (
      node.kind === 'Call' &&
      node.callee.kind === 'Member' &&
      !node.callee.computed &&
      node.callee.property.kind === 'Ident' &&
      HTTP_METHODS.has(node.callee.property.name) &&
      node.args[0]?.kind === 'Literal' &&
      node.args[0].type === 'string'
    ) {
      const raw = node.args[0].raw.slice(1, -1);
      if (raw.startsWith('/')) {
        keys.push({
          kind: 'route',
          name: raw,
          declares: true,
          start: node.args[0].start + 1,
          end: Math.max(node.args[0].start + 1, node.args[0].end - 1),
          detail: node.callee.property.name.toUpperCase(),
        });
      }
    }

    // `process.env.API_KEY`
    if (
      node.kind === 'Member' &&
      !node.computed &&
      node.property.kind === 'Ident' &&
      node.object.kind === 'Member' &&
      !node.object.computed &&
      node.object.object.kind === 'Ident' &&
      node.object.object.name === 'process' &&
      node.object.property.kind === 'Ident' &&
      node.object.property.name === 'env'
    ) {
      keys.push({
        kind: 'env',
        name: node.property.name,
        declares: false,
        start: node.property.start,
        end: node.property.end,
      });
    }
  });
  return keys;
}

export function frameworkKeyAt(keys: readonly FrameworkKeyUse[], offset: number): FrameworkKeyUse | undefined {
  return keys.find((k) => k.start <= offset && offset <= k.end);
}

export interface EnvKeyDecl {
  name: string;
  start: number;
  end: number;
}

const ENV_KEY_LINE_RE = /^[ \t]*(?:export[ \t]+)?([A-Za-z_][A-Za-z0-9_]*)[ \t]*=/;

/**
 * Extracts only key names and character offsets from `.env` / `.env.example` files.
 * Values are intentionally never captured or retained.
 */
export function parseEnvKeys(src: string): EnvKeyDecl[] {
  const out: EnvKeyDecl[] = [];
  let lineStart = 0;
  while (lineStart <= src.length) {
    const nl = src.indexOf('\n', lineStart);
    const lineEnd = nl >= 0 ? nl : src.length;
    const line = src.slice(lineStart, lineEnd);
    const m = ENV_KEY_LINE_RE.exec(line);
    if (m) {
      const name = m[1];
      const nameIdx = line.indexOf(name);
      if (nameIdx >= 0) {
        out.push({ name, start: lineStart + nameIdx, end: lineStart + nameIdx + name.length });
      }
    }
    if (nl < 0) break;
    lineStart = nl + 1;
  }
  return out;
}
