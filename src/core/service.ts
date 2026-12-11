/**
 * Core JS/TS language intelligence service (zero `vscode` imports).
 *
 * Provides document parsing, type inference & control-flow narrowing, name
 * resolution, Visual Studio Quick Info hovers, completions (with auto-imports),
 * signature help, cross-file references, semantic tokens, inlay hints, and
 * fuzzy workspace symbol search.
 */
import {
  pathAt, walk, walkWithPath, type ArrowFunction, type CallExpr,
  type Expr, type FunctionDecl, type FunctionExpr, type MemberExpr, type MethodDef,
  type NewExpr, type Node, type Pattern, type Program, type Span, type SyntaxError,
} from './ast';
import type { Index } from './index';
import type { DocNotes } from './jsdoc';
import { KEYWORDS, type Comment, type Token } from './lexer';
import { parse } from './parser';
import { analyze, type FileInfo, type Sym, type SymKind } from './symbols';

export interface Doc {
  uri: string;
  src: string;
  program: Program;
  tokens: Token[];
  comments: Comment[];
  errors: SyntaxError[];
  info: FileInfo;
  isTs: boolean;
  isJsx: boolean;
  tooDeep?: boolean;
}

export function openDoc(uri: string, src: string, relPath = '', moduleKey = ''): Doc {
  const isDts = /\.d\.[cm]?ts$/i.test(uri) || /\.d\.[cm]?ts$/i.test(relPath);
  const isTs = isDts || /\.[cm]?tsx?$/i.test(uri) || /\.[cm]?tsx?$/i.test(relPath);
  const isJsx = !isTs || /\.tsx$/i.test(uri) || /\.tsx$/i.test(relPath);
  const parsed = parse(src, { ts: isTs, jsx: isJsx });
  const info = analyze(uri, relPath, moduleKey, parsed.program, isDts);
  return {
    uri,
    src,
    program: parsed.program,
    tokens: parsed.tokens,
    comments: parsed.comments,
    errors: parsed.errors,
    info,
    isTs,
    isJsx,
    tooDeep: parsed.tooDeep,
  };
}

export interface LocalBinding {
  name: string;
  type?: string;
  start: number;
  end: number;
  isParam?: boolean;
  isConst?: boolean;
  scopeNode: Node;
}

export interface Resolved {
  syms: Sym[];
  local?: LocalBinding;
  moduleSpec?: string;
  range: Span;
}

export interface HoverInfo {
  signature: string;
  summary?: string;
  notes?: DocNotes;
  deprecated?: boolean;
  docsUrl?: string;
  range: Span;
}

export interface CompletionItemInfo {
  label: string;
  kind: SymKind | 'keyword';
  detail?: string;
  sym?: Sym;
  insertText?: string;
  deprecated?: boolean;
  autoImport?: { specifier: string; name: string; isDefault?: boolean };
}

export interface SignatureHelpInfo {
  label: string;
  params: { label: string; doc?: string }[];
  activeParam: number;
  summary?: string;
}

export const TOKEN_TYPES = [
  'namespace',
  'class',
  'interface',
  'enum',
  'enumMember',
  'type',
  'typeParameter',
  'function',
  'method',
  'property',
  'parameter',
  'variable',
] as const;

export const TOKEN_MODIFIERS = [
  'declaration',
  'readonly',
  'static',
  'deprecated',
  'async',
  'defaultLibrary',
] as const;

export interface SemanticTokenInfo {
  start: number;
  length: number;
  type: typeof TOKEN_TYPES[number];
  modifiers: (typeof TOKEN_MODIFIERS[number])[];
}

export interface InlayHintInfo {
  offset: number;
  label: string;
  kind: 'parameter' | 'type';
  paddingLeft?: boolean;
  paddingRight?: boolean;
  edit?: { start: number; end: number; text: string };
}

export interface InlayHintOptions {
  parameterNames: 'none' | 'literals' | 'all';
  variableTypes: boolean;
  returnTypes: boolean;
}

export interface HighlightInfo extends Span {
  write?: boolean;
}

export interface CallSiteInfo {
  callee: Sym;
  span: Span;
}

export interface IncomingCallInfo {
  caller?: Sym;
  span: Span;
}

const PRIMITIVE_TO_INTERFACE: Record<string, string> = {
  string: 'String',
  number: 'Number',
  boolean: 'Boolean',
};

const MDN_JS_GLOBALS = new Set([
  'Array', 'Object', 'String', 'Number', 'Promise', 'Map', 'Set', 'WeakMap',
  'WeakSet', 'RegExp', 'Date', 'Error', 'TypeError', 'RangeError',
  'SyntaxError', 'ReferenceError', 'AggregateError', 'Math', 'JSON',
  'ArrayBuffer', 'Uint8Array', 'Intl', 'Reflect', 'parseInt', 'parseFloat',
  'isNaN', 'isFinite', 'encodeURI', 'encodeURIComponent', 'decodeURI',
  'decodeURIComponent',
]);

const MDN_WEB_APIS = new Set([
  'URL', 'URLSearchParams', 'Headers', 'Response', 'RequestInit',
  'AbortController', 'AbortSignal', 'HTMLElement', 'DOMTokenList',
  'DOMStringMap', 'Document', 'Window', 'Event', 'CustomEvent',
  'KeyboardEvent', 'MouseEvent', 'HTMLInputElement', 'HTMLFormElement',
  'FormData', 'Blob', 'TextEncoder', 'TextDecoder', 'WebSocket',
  'Performance', 'Console', 'console', 'document', 'window', 'performance',
  'fetch', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval',
  'queueMicrotask', 'structuredClone', 'requestAnimationFrame',
  'cancelAnimationFrame', 'atob', 'btoa',
]);

export function docsPage(sym: Sym): string | undefined {
  if (sym.fqn.startsWith('node:')) {
    const mod = sym.fqn.split('.')[0].slice(5).split('/')[0];
    return `https://nodejs.org/api/${mod}.html`;
  }
  const root = sym.container ?? sym.name;
  if (MDN_JS_GLOBALS.has(root)) {
    return `https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/${root}`;
  }
  if (MDN_WEB_APIS.has(root)) {
    return `https://developer.mozilla.org/en-US/docs/Web/API/${root}`;
  }
  return undefined;
}

export function formatSignature(sym: Sym): string {
  const tp = sym.typeParams?.length ? `<${sym.typeParams.join(', ')}>` : '';
  const mods = sym.modifiers?.length ? `${sym.modifiers.join(' ')} ` : '';
  const asyncPrefix = sym.async ? 'async ' : '';
  switch (sym.kind) {
    case 'class':
      return `${mods}class ${sym.name}${tp}`;
    case 'interface':
      return `interface ${sym.name}${tp}`;
    case 'typeAlias':
      return `type ${sym.name}${tp}${sym.type ? ` = ${sym.type}` : ''}`;
    case 'enum':
      return `${mods}enum ${sym.name}`;
    case 'enumMember':
      return `(enum member) ${sym.fqn}${sym.type ? `: ${sym.type}` : ''}`;
    case 'namespace':
      return `namespace ${sym.name}`;
    case 'function': {
      const ps = (sym.params ?? []).map((p) => `${p.rest ? '...' : ''}${p.name}${p.optional ? '?' : ''}${p.type ? `: ${p.type}` : ''}`).join(', ');
      return `${asyncPrefix}function ${sym.name}${tp}(${ps})${sym.type ? `: ${sym.type}` : ''}`;
    }
    case 'method': {
      const ps = (sym.params ?? []).map((p) => `${p.rest ? '...' : ''}${p.name}${p.optional ? '?' : ''}${p.type ? `: ${p.type}` : ''}`).join(', ');
      const owner = sym.container ? `${sym.container.split('.').pop()}.` : '';
      return `(method) ${mods}${asyncPrefix}${owner}${sym.name}${tp}(${ps})${sym.type ? `: ${sym.type}` : ''}`;
    }
    case 'property': {
      const owner = sym.container ? `${sym.container.split('.').pop()}.` : '';
      return `(property) ${mods}${owner}${sym.name}${sym.type ? `: ${sym.type}` : ''}`;
    }
    case 'constant':
      return `const ${sym.name}${sym.type ? `: ${sym.type}` : ''}`;
    case 'variable':
      return `let ${sym.name}${sym.type ? `: ${sym.type}` : ''}`;
    case 'module':
      return `module "${sym.name}"`;
  }
}

function isFnNode(node: Node): node is FunctionDecl | FunctionExpr | ArrowFunction | MethodDef {
  return node.kind === 'FunctionDecl' || node.kind === 'FunctionExpr' || node.kind === 'ArrowFunction' || node.kind === 'MethodDef';
}

function collectPatternBindings(pat: Pattern, out: LocalBinding[], scopeNode: Node, typeHint?: string, isConst?: boolean, isParam?: boolean): void {
  switch (pat.kind) {
    case 'Ident':
      if (pat.name) out.push({ name: pat.name, type: typeHint, start: pat.start, end: pat.end, isConst, isParam, scopeNode });
      return;
    case 'AssignPattern':
      collectPatternBindings(pat.left, out, scopeNode, typeHint, isConst, isParam);
      return;
    case 'RestPattern':
      collectPatternBindings(pat.arg, out, scopeNode, typeHint, isConst, isParam);
      return;
    case 'ArrayPattern':
      for (const item of pat.items) if (item) collectPatternBindings(item, out, scopeNode, undefined, isConst, isParam);
      return;
    case 'ObjectPattern':
      for (const prop of pat.props) collectPatternBindings(prop.value, out, scopeNode, undefined, isConst, isParam);
      return;
    case 'Member':
      return;
  }
}

const ARRAY_CALLBACK_METHODS = new Set([
  'map', 'filter', 'forEach', 'find', 'findIndex', 'findLast', 'findLastIndex',
  'some', 'every', 'flatMap',
]);

function literalPreview(expr: Expr | undefined): string | undefined {
  let cur = expr;
  while (cur && (cur.kind === 'AsExpr' || cur.kind === 'SatisfiesExpr')) cur = cur.expr;
  if (!cur) return undefined;
  if (cur.kind === 'Literal') {
    if (cur.type === 'number' || cur.type === 'bigint' || cur.type === 'boolean' || cur.type === 'null') {
      return cur.raw;
    }
    if (cur.type === 'string' && cur.raw.length <= 60) {
      return cur.raw;
    }
  }
  if (cur.kind === 'Unary' && (cur.op === '-' || cur.op === '+') && cur.operand.kind === 'Literal' && cur.operand.type === 'number') {
    return `${cur.op}${cur.operand.raw}`;
  }
  return undefined;
}

function nodeModulePrefixes(specifier: string): string[] {
  const out = [specifier];
  if (!specifier.startsWith('node:')) out.push(`node:${specifier}`);
  if (specifier === 'node:assert/strict' || specifier === 'assert/strict') {
    out.push('node:assert');
  }
  return out;
}

function exprKeyText(expr: Expr): string | undefined {
  if (expr.kind === 'Ident') return expr.name;
  if (expr.kind === 'Member' && !expr.computed && expr.property.kind === 'Ident') {
    const base = exprKeyText(expr.object);
    return base ? `${base}.${expr.property.name}` : undefined;
  }
  return undefined;
}

export class Service {
  private inferDepth = 0;
  private readonly returnCache = new WeakMap<Doc, Map<number, string | null>>();
  private readonly docSymMap = new WeakMap<Doc, Map<string, Sym[]>>();
  constructor(readonly index: Index) {}

  private symsInDoc(doc: Doc, name: string): Sym[] {
    let map = this.docSymMap.get(doc);
    if (!map) {
      map = new Map();
      for (const s of doc.info.symbols) {
        const list = map.get(s.name);
        if (list) list.push(s);
        else map.set(s.name, [s]);
      }
      this.docSymMap.set(doc, map);
    }
    return map.get(name) ?? [];
  }

  private findDeclaredModuleMember(specifier: string, memberName: string): readonly Sym[] {
    for (const prefix of nodeModulePrefixes(specifier)) {
      const found = this.index.findFqn(`${prefix}.${memberName}`);
      if (found.length > 0) return found;
    }
    return [];
  }

  private inferReturnType(doc: Doc, sym: Sym): string | undefined {
    if (sym.type) return sym.type;
    if ((sym.kind !== 'function' && sym.kind !== 'method') || sym.uri !== doc.uri) return undefined;
    let map = this.returnCache.get(doc);
    if (!map) {
      map = new Map();
      this.returnCache.set(doc, map);
    }
    if (map.has(sym.start)) return map.get(sym.start) ?? undefined;
    // Mark in-progress as `null` to prevent infinite recursion on recursive functions like `filesIn()`
    map.set(sym.start, null);

    const fnPath = pathAt(doc.program, sym.start);
    let fnNode: FunctionDecl | MethodDef | ArrowFunction | FunctionExpr | undefined;
    for (let i = fnPath.length - 1; i >= 0; i--) {
      const n = fnPath[i];
      if ((n.kind === 'FunctionDecl' || n.kind === 'MethodDef') && n.start === sym.start) {
        fnNode = n;
        break;
      }
      if (n.kind === 'VarDeclarator' && n.start === sym.start && (n.init?.kind === 'ArrowFunction' || n.init?.kind === 'FunctionExpr')) {
        fnNode = n.init;
        break;
      }
    }
    if (!fnNode || !fnNode.body) return undefined;

    const retTypes = new Set<string>();
    if (fnNode.kind === 'ArrowFunction' && fnNode.body.kind !== 'Block') {
      const t = this.inferExprType(doc, fnNode.body, fnPath);
      if (t) retTypes.add(t);
    } else {
      const prefixPath = fnPath.slice(0, -1);
      walkWithPath(fnNode.body, (inner, subPath) => {
        if (inner !== fnNode!.body && isFnNode(inner)) return false;
        if (inner.kind === 'Return' && inner.arg) {
          const t = this.inferExprType(doc, inner.arg, [...prefixPath, ...subPath]);
          if (t) retTypes.add(t);
        }
      });
    }
    if (retTypes.size === 0) return undefined;
    const union = [...retTypes].join(' | ');
    const finalType = fnNode.async ? `Promise<${union}>` : union;
    map.set(sym.start, finalType);
    return finalType;
  }

  /** Finds a single local binding by name visible at `offset`, inferring its type only if `needType` is true. */
  findLocal(doc: Doc, offset: number, name: string, needType = false, existingPath?: readonly Node[]): LocalBinding | undefined {
    const path = existingPath ?? pathAt(doc.program, offset);
    for (let i = path.length - 1; i >= 0; i--) {
      const node = path[i];
      if (isFnNode(node)) {
        for (let pIdx = 0; pIdx < node.params.length; pIdx++) {
          const p = node.params[pIdx];
          const list: LocalBinding[] = [];
          collectPatternBindings(p.pattern, list, node, p.type?.text, false, true);
          const hit = list.find((b) => b.name === name);
          if (hit) {
            // Inherit JSDoc `@param {Type}` types for plain JS / .mjs function & method parameters
            if (needType && !hit.type) {
              for (const s of doc.info.symbols) {
                if (s.start === node.start && s.params?.[pIdx]?.type) {
                  hit.type = s.params[pIdx].type;
                  break;
                }
                for (const m of s.members ?? []) {
                  if (m.start === node.start && m.params?.[pIdx]?.type) {
                    hit.type = m.params[pIdx].type;
                    break;
                  }
                }
                if (hit.type) break;
              }
            }
            // Infer element type for first parameter of array callbacks (`items.map((item) => ...)`)
            if (needType && !hit.type && pIdx === 0 && (node.kind === 'ArrowFunction' || node.kind === 'FunctionExpr')) {
              const callNode = path[i - 1];
              if (
                callNode?.kind === 'Call' &&
                callNode.args[0] === node &&
                callNode.callee.kind === 'Member' &&
                !callNode.callee.computed &&
                callNode.callee.property.kind === 'Ident' &&
                ARRAY_CALLBACK_METHODS.has(callNode.callee.property.name)
              ) {
                const arrType = this.inferExprType(doc, callNode.callee.object, path);
                if (arrType?.endsWith('[]')) hit.type = arrType.slice(0, -2);
              }
            }
            return hit;
          }
        }
      }
      if (node.kind === 'Catch' && node.param) {
        const list: LocalBinding[] = [];
        collectPatternBindings(node.param, list, node, node.paramType?.text ?? 'unknown');
        const hit = list.find((b) => b.name === name);
        if (hit) return hit;
      }
      if (node.kind === 'For' && node.init?.kind === 'VarDecl') {
        for (const d of node.init.decls) {
          const list: LocalBinding[] = [];
          collectPatternBindings(d.id, list, node, d.type?.text, node.init.declKind === 'const');
          const hit = list.find((b) => b.name === name);
          if (hit) {
            if (needType && !hit.type && d.init) hit.type = this.inferExprType(doc, d.init, path);
            return hit;
          }
        }
      }
      if ((node.kind === 'ForIn' || node.kind === 'ForOf') && node.left.kind === 'VarDecl') {
        for (const d of node.left.decls) {
          const list: LocalBinding[] = [];
          collectPatternBindings(d.id, list, node, d.type?.text, node.left.declKind === 'const');
          const hit = list.find((b) => b.name === name);
          if (hit) {
            if (needType && !hit.type) {
              if (node.kind === 'ForIn') {
                hit.type = 'string';
              } else {
                const rhsType = this.inferExprType(doc, node.right, path);
                if (rhsType?.endsWith('[]')) {
                  hit.type = rhsType.slice(0, -2);
                } else if (rhsType === 'string') {
                  hit.type = 'string';
                } else if (rhsType) {
                  const iterMatch = /^(?:Set|Iterable|AsyncIterable|ReadonlyArray|Array)<(.+)>$/.exec(rhsType);
                  if (iterMatch) {
                    hit.type = iterMatch[1].trim();
                  } else if (d.id.kind === 'ArrayPattern') {
                    const mapMatch = /^Map<([^,]+),\s*(.+)>$/.exec(rhsType);
                    if (mapMatch) {
                      const idx = d.id.items.findIndex((it) => it?.kind === 'Ident' && it.name === hit.name);
                      if (idx === 0) hit.type = mapMatch[1].trim();
                      else if (idx === 1) hit.type = mapMatch[2].trim();
                    }
                  }
                }
              }
            }
            return hit;
          }
        }
      }
      if (node.kind === 'Block' || node.kind === 'Program' || node.kind === 'SwitchCase' || node.kind === 'StaticBlock') {
        const stmts = node.kind === 'SwitchCase' ? node.consequent : node.body;
        // Top-level Program declarations are already indexed in `doc.info.symbols` (O(1) via `symsInDoc`).
        if (node.kind === 'Program' && stmts.length > 32) continue;
        // Scan backwards from the last statement before `offset` so the nearest binding wins.
        for (let sIdx = stmts.length - 1; sIdx >= 0; sIdx--) {
          const stmt = stmts[sIdx];
          if (stmt.start > offset && stmt.kind !== 'FunctionDecl') continue;
          if (stmt.kind === 'VarDecl') {
            for (const d of stmt.decls) {
              if (d.start > offset) continue;
              const inInit = Boolean(d.init && offset >= d.init.start && offset <= d.init.end);
              if (inInit) continue;
              const list: LocalBinding[] = [];
              collectPatternBindings(d.id, list, node, d.type?.text, stmt.declKind === 'const');
              const hit = list.find((b) => b.name === name);
              if (hit) {
                if (needType && !hit.type && d.init) {
                  if (d.id.kind === 'Ident') {
                    hit.type = this.inferExprType(doc, d.init, path);
                  } else if (d.id.kind === 'ArrayPattern') {
                    const initType = this.inferExprType(doc, d.init, path);
                    if (initType?.endsWith('[]')) hit.type = initType.slice(0, -2);
                  } else if (d.id.kind === 'ObjectPattern') {
                    const initType = this.inferExprType(doc, d.init, path);
                    const owner = initType ? this.resolveTypeSym(initType) : undefined;
                    if (owner) {
                      const prop = d.id.props.find((p) => {
                        const val = p.value.kind === 'AssignPattern' ? p.value.left : p.value;
                        return val.kind === 'Ident' && val.name === hit.name;
                      });
                      const keyName = prop?.key?.kind === 'Ident' ? prop.key.name : hit.name;
                      const member = this.index.member(owner, keyName);
                      if (member?.type) hit.type = member.type;
                    }
                  }
                }
                return hit;
              }
            }
          } else if (stmt.kind === 'FunctionDecl' && stmt.name?.name === name && node.kind !== 'Program') {
            return { name: stmt.name.name, type: stmt.returnType?.text, start: stmt.name.start, end: stmt.name.end, scopeNode: node };
          }
        }
      }
    }
    return undefined;
  }

  /** Collects local bindings visible at `offset` (innermost first, without eager expression type inference). */
  localsAt(doc: Doc, offset: number): LocalBinding[] {
    const path = pathAt(doc.program, offset);
    const bindings: LocalBinding[] = [];
    const seen = new Set<string>();

    const add = (b: LocalBinding): void => {
      if (!seen.has(b.name)) {
        seen.add(b.name);
        bindings.push(b);
      }
    };

    for (let i = path.length - 1; i >= 0; i--) {
      const node = path[i];
      if (isFnNode(node)) {
        for (const p of node.params) {
          const list: LocalBinding[] = [];
          collectPatternBindings(p.pattern, list, node, p.type?.text, false, true);
          for (const b of list) add(b);
        }
      }
      if (node.kind === 'Catch' && node.param) {
        const list: LocalBinding[] = [];
        collectPatternBindings(node.param, list, node, node.paramType?.text ?? 'unknown');
        for (const b of list) add(b);
      }
      if (node.kind === 'For' && node.init?.kind === 'VarDecl') {
        for (const d of node.init.decls) {
          const list: LocalBinding[] = [];
          collectPatternBindings(d.id, list, node, d.type?.text, node.init.declKind === 'const');
          for (const b of list) add(b);
        }
      }
      if ((node.kind === 'ForIn' || node.kind === 'ForOf') && node.left.kind === 'VarDecl') {
        for (const d of node.left.decls) {
          const list: LocalBinding[] = [];
          collectPatternBindings(d.id, list, node, d.type?.text, node.left.declKind === 'const');
          for (const b of list) add(b);
        }
      }
      if (node.kind === 'Block' || node.kind === 'Program' || node.kind === 'SwitchCase' || node.kind === 'StaticBlock') {
        const stmts = node.kind === 'SwitchCase' ? node.consequent : node.body;
        for (const stmt of stmts) {
          if (stmt.start > offset && stmt.kind !== 'FunctionDecl') continue;
          if (stmt.kind === 'VarDecl') {
            for (const d of stmt.decls) {
              if (d.end >= offset) continue;
              const list: LocalBinding[] = [];
              collectPatternBindings(d.id, list, node, d.type?.text, stmt.declKind === 'const');
              for (const b of list) add(b);
            }
          } else if (stmt.kind === 'FunctionDecl' && stmt.name?.name && node.kind !== 'Program') {
            add({ name: stmt.name.name, type: stmt.returnType?.text, start: stmt.name.start, end: stmt.name.end, scopeNode: node });
          }
        }
      }
    }
    return bindings;
  }

  /** Infers the TypeScript type of an expression conservatively. */
  inferExprType(doc: Doc, expr: Expr | undefined, path: readonly Node[]): string | undefined {
    if (!expr || this.inferDepth >= 12) return undefined;
    this.inferDepth++;
    try {
      return this.inferExprTypeInner(doc, expr, path);
    } finally {
      this.inferDepth--;
    }
  }

  private inferExprTypeInner(doc: Doc, expr: Expr, path: readonly Node[]): string | undefined {
    switch (expr.kind) {
      case 'Literal':
        if (expr.type === 'number') return 'number';
        if (expr.type === 'bigint') return 'bigint';
        if (expr.type === 'string' || expr.type === 'template') return 'string';
        if (expr.type === 'boolean') return 'boolean';
        if (expr.type === 'null') return 'null';
        if (expr.type === 'regex') return 'RegExp';
        return undefined;
      case 'AsExpr':
      case 'SatisfiesExpr':
        return expr.type.text === 'const' ? this.inferExprType(doc, expr.expr, path) : expr.type.text;
      case 'TypeAssertion':
        return expr.type.text;
      case 'NonNull': {
        const inner = this.inferExprType(doc, expr.expr, path);
        return inner?.replace(/\s*\|\s*(?:null|undefined)\b/g, '').trim();
      }
      case 'Await': {
        const inner = this.inferExprType(doc, expr.arg, path);
        const m = /^Promise<(.+)>$/.exec(inner ?? '');
        return m ? m[1] : inner;
      }
      case 'New':
        return expr.callee.kind === 'Ident' ? expr.callee.name : undefined;
      case 'This': {
        for (let i = path.length - 1; i >= 0; i--) {
          const n = path[i];
          if (n.kind === 'ClassDecl' || n.kind === 'ClassExpr') {
            if (n.name?.name) return n.name.name;
            const anon = doc.info.symbols.find((s) => s.kind === 'class' && s.start === n.start);
            if (anon) return anon.fqn;
          }
        }
        return undefined;
      }
      case 'Array': {
        const first = expr.items.find((x): x is Expr => x !== null);
        const elem = first ? this.inferExprType(doc, first, path) : undefined;
        return elem ? `${elem}[]` : 'unknown[]';
      }
      case 'Ident': {
        // Control-flow narrowing from enclosing `if (typeof x === '...')` or `if (x instanceof Foo)`
        const narrowed = this.narrowedType(expr.name, path, expr.start);
        if (narrowed) return narrowed;
        const local = this.findLocal(doc, expr.start, expr.name, true, path);
        if (local?.type) return local.type;
        const resolved = this.resolveName(doc, expr.name);
        if (resolved.length > 0) {
          // In expression (value) position, prefer value-space symbols (`const Number: NumberConstructor`,
          // `const Object: ObjectConstructor`, classes, enums, namespaces) over pure type interfaces.
          const sym = resolved.find((s) => s.kind !== 'interface' && s.kind !== 'typeAlias') ?? resolved[0];
          if (sym.kind === 'class' || sym.kind === 'interface' || sym.kind === 'enum' || sym.kind === 'typeAlias' || sym.kind === 'namespace') {
            return sym.fqn;
          }
          if (sym.members?.length) {
            return sym.fqn;
          }
          return sym.type;
        }
        return undefined;
      }
      case 'Member': {
        if (expr.computed) {
          const objType = this.inferExprType(doc, expr.object, path);
          if (objType?.endsWith('[]')) return objType.slice(0, -2);
          return undefined;
        }
        const mKey = exprKeyText(expr);
        if (mKey) {
          const narrowed = this.narrowedType(mKey, path, expr.start);
          if (narrowed) return narrowed;
        }
        if (expr.property.kind !== 'Ident') return undefined;
        if (expr.object.kind === 'Ident' && expr.object.name === 'import' && expr.property.name === 'meta') {
          return 'ImportMeta';
        }
        const objType = this.inferExprType(doc, expr.object, path);
        if (!objType) return undefined;
        const owner = this.resolveTypeSym(objType);
        const member = owner ? this.index.member(owner, expr.property.name) : undefined;
        return member?.type;
      }
      case 'Call': {
        if (expr.callee.kind === 'Ident') {
          const calleeName = expr.callee.name;
          if (calleeName === 'String') return 'string';
          if (calleeName === 'Number') return 'number';
          if (calleeName === 'Boolean') return 'boolean';
          if (calleeName === 'BigInt') return 'bigint';
          const syms = this.resolveName(doc, calleeName);
          if (syms[0]) return syms[0].type ?? this.inferReturnType(doc, syms[0]);
        } else if (expr.callee.kind === 'Member' && !expr.callee.computed && expr.callee.property.kind === 'Ident') {
          const propName = expr.callee.property.name;
          const objType = this.inferExprType(doc, expr.callee.object, path);
          if (objType) {
            const owner = this.resolveTypeSym(objType);
            const member = owner ? this.index.member(owner, propName) : undefined;
            const retType = member ? (member.type ?? this.inferReturnType(doc, member)) : undefined;
            if (retType) {
              // Preserve array element type across chained methods (`.filter`, `.slice`, `.find`, `.at`, `.map`, `.flatMap`)
              if (objType.endsWith('[]')) {
                const elem = objType.slice(0, -2);
                if (retType === 'T[]') return `${elem}[]`;
                if (retType === 'T') return elem;
                if (retType === 'T | undefined') return `${elem} | undefined`;
                if (retType === 'U[]') return 'unknown[]';
              }
              return retType;
            }
          }
          // Default or namespace import member call: `fs.readFileSync(...)`, `path.join(...)`
          if (expr.callee.object.kind === 'Ident') {
            const nsName = expr.callee.object.name;
            const imp = doc.info.imports.find((i) => i.local === nsName && (i.imported === '*' || i.imported === 'default'));
            if (imp) {
              const modMember = this.findDeclaredModuleMember(imp.specifier, propName)[0];
              if (modMember?.type) return modMember.type;
            }
          }
        }
        return undefined;
      }
      case 'Binary':
        if (['===', '!==', '==', '!=', '<', '<=', '>', '>=', 'in', 'instanceof'].includes(expr.op)) return 'boolean';
        if (['-', '*', '/', '%', '**', '&', '|', '^', '<<', '>>', '>>>'].includes(expr.op)) return 'number';
        if (expr.op === '+') {
          const lt = this.inferExprType(doc, expr.left, path);
          const rt = this.inferExprType(doc, expr.right, path);
          if (lt === 'string' || rt === 'string') return 'string';
          if (lt === 'number' && rt === 'number') return 'number';
        }
        return undefined;
      case 'Unary':
        if (expr.op === '!') return 'boolean';
        if (expr.op === 'typeof') return 'string';
        if (expr.op === '-' || expr.op === '+' || expr.op === '~') return 'number';
        return undefined;
      case 'Conditional': {
        const c = this.inferExprType(doc, expr.consequent, path);
        const a = this.inferExprType(doc, expr.alternate, path);
        if (c && a) return c === a ? c : `${c} | ${a}`;
        return c ?? a;
      }
      case 'Logical': {
        if (expr.op === '&&') return this.inferExprType(doc, expr.right, path);
        const l = this.inferExprType(doc, expr.left, path)
          ?.replace(/\s*\|\s*(?:null|undefined)\b/g, '')
          .replace(/\b(?:null|undefined)\s*\|\s*/g, '')
          .trim();
        const r = this.inferExprType(doc, expr.right, path);
        if (l && r) return l === r ? l : `${l} | ${r}`;
        return l || r;
      }
      default:
        return undefined;
    }
  }

  private checkGuard(guard: Expr, targetKey: string): string | undefined {
    if (guard.kind === 'Logical' && guard.op === '&&') {
      return this.checkGuard(guard.right, targetKey) ?? this.checkGuard(guard.left, targetKey);
    }
    if (guard.kind === 'Binary' && (guard.op === '===' || guard.op === '==')) {
      if (guard.left.kind === 'Unary' && guard.left.op === 'typeof' && exprKeyText(guard.left.operand) === targetKey && guard.right.kind === 'Literal' && guard.right.type === 'string') {
        return guard.right.raw.slice(1, -1);
      }
    }
    if (guard.kind === 'Binary' && guard.op === 'instanceof' && exprKeyText(guard.left) === targetKey && guard.right.kind === 'Ident') {
      return guard.right.name;
    }
    if (
      guard.kind === 'Call' &&
      guard.callee.kind === 'Member' &&
      !guard.callee.computed &&
      guard.callee.object.kind === 'Ident' &&
      guard.callee.object.name === 'Array' &&
      guard.callee.property.kind === 'Ident' &&
      guard.callee.property.name === 'isArray' &&
      guard.args[0] &&
      exprKeyText(guard.args[0]) === targetKey
    ) {
      return 'unknown[]';
    }
    return undefined;
  }

  private narrowedType(targetKey: string, path: readonly Node[], offset: number): string | undefined {
    for (let i = path.length - 1; i >= 0; i--) {
      const n = path[i];
      if (n.kind === 'If' && n.consequent.start <= offset && offset <= n.consequent.end) {
        const hit = this.checkGuard(n.test, targetKey);
        if (hit) return hit;
      }
      if (n.kind === 'Logical' && n.op === '&&' && n.right.start <= offset && offset <= n.right.end) {
        const hit = this.checkGuard(n.left, targetKey);
        if (hit) return hit;
      }
    }
    return undefined;
  }

  /** Resolves a type string (like `string`, `User[]`, `Promise<User>`, `User | null`) to its backing `Sym`. */
  resolveTypeSym(typeName: string): Sym | undefined {
    const clean = typeName
      .replace(/\s*\|\s*(?:null|undefined)\b/g, '')
      .replace(/\b(?:null|undefined)\s*\|\s*/g, '')
      .trim();
    if (clean.endsWith('[]')) {
      return this.index.findType('Array');
    }
    const base = clean.replace(/<.*$/, '').trim();
    const mapped = PRIMITIVE_TO_INTERFACE[base] ?? base;
    return this.index.findType(mapped);
  }

  /** Resolves an unqualified identifier in `doc` (file symbols -> imports -> global/stub index). */
  resolveName(doc: Doc, name: string): Sym[] {
    // 1. Same-file top-level declarations (O(1) via per-Doc symbol map)
    const localSyms = this.symsInDoc(doc, name);
    if (localSyms.length > 0) return localSyms;

    // 2. Imported symbols
    const imp = doc.info.imports.find((i) => i.local === name);
    if (imp) {
      const targetFiles = this.index.resolveModule(doc.info, imp.specifier);
      for (const file of targetFiles) {
        if (imp.imported === 'default') {
          const def = file.symbols.find((s) => s.isDefaultExport);
          if (def) return [def];
        } else if (imp.imported === '*') {
          return file.symbols.filter((s) => s.exported);
        } else {
          const found = file.symbols.find((s) => s.name === imp.imported);
          if (found) return [found];
        }
      }
      // Also check `declare module 'specifier'` namespace symbols (e.g. `node:fs`, `node:assert/strict`)
      const nsSyms = this.findDeclaredModuleMember(imp.specifier, imp.imported);
      if (nsSyms.length > 0) return [...nsSyms];
    }

    // 3. Global declarations (from `.d.ts` stubs or global scripts)
    const globals = this.index.findShort(name).filter((s) => !s.container && this.index.files.get(s.uri)?.isDts);
    if (globals.length > 0) return globals;

    return [];
  }

  /** Resolves the symbol or local binding under `offset`. */
  resolve(doc: Doc, offset: number, inferLocalType = false, existingPath?: readonly Node[]): Resolved | undefined {
    const path = existingPath ?? pathAt(doc.program, offset);
    const leaf = path[path.length - 1];
    if (!leaf) return undefined;

    // Import specifier string click -> module target
    for (const imp of doc.info.imports) {
      if (imp.specifierStart <= offset && offset <= imp.specifierEnd) {
        const files = this.index.resolveModule(doc.info, imp.specifier);
        const syms = files[0]?.symbols.slice(0, 1) ?? [];
        return { syms, moduleSpec: imp.specifier, range: { start: imp.specifierStart, end: imp.specifierEnd } };
      }
    }

    if (leaf.kind !== 'Ident' && leaf.kind !== 'PrivateIdent') return undefined;
    const parent = path[path.length - 2];

    // Renamed import specifier: `import { FOO as BAR } from './mod'` when cursor is on `FOO`
    if (parent?.kind === 'ImportSpecifier' && parent.imported === leaf) {
      const imp = doc.info.imports.find((i) => i.local === parent.local.name && i.imported === leaf.name);
      if (imp) {
        for (const f of this.index.resolveModule(doc.info, imp.specifier)) {
          const sym = f.symbols.find((s) => s.name === leaf.name);
          if (sym) return { syms: [sym], range: { start: leaf.start, end: leaf.end } };
        }
      }
    }

    // Member access: `obj.prop`
    if (parent?.kind === 'Member' && !parent.computed && parent.property === leaf) {
      const objType = this.inferExprType(doc, parent.object, path);
      if (objType) {
        const owner = this.resolveTypeSym(objType);
        if (owner) {
          const member = this.index.member(owner, leaf.name);
          if (member) {
            return { syms: [member], range: { start: leaf.start, end: leaf.end } };
          }
        }
        // Namespace member lookup (e.g. `Intl.DateTimeFormat`, `Reflect.get`)
        const nsMember = this.index.findFqn(`${objType}.${leaf.name}`);
        if (nsMember.length > 0) {
          return { syms: [...nsMember], range: { start: leaf.start, end: leaf.end } };
        }
      }
      // Namespace or default module import member: `fs.readFileSync`, `assert.strictEqual`
      if (parent.object.kind === 'Ident') {
        const nsName = parent.object.name;
        const imp = doc.info.imports.find((i) => i.local === nsName && (i.imported === '*' || i.imported === 'default'));
        if (imp) {
          if (imp.imported === '*') {
            const targetFiles = this.index.resolveModule(doc.info, imp.specifier);
            for (const f of targetFiles) {
              const sym = f.symbols.find((s) => s.name === leaf.name);
              if (sym) return { syms: [sym], range: { start: leaf.start, end: leaf.end } };
            }
          }
          const nsSyms = this.findDeclaredModuleMember(imp.specifier, leaf.name);
          if (nsSyms.length > 0) return { syms: [...nsSyms], range: { start: leaf.start, end: leaf.end } };
        }
        // Local object-literal property access: `const cfg = { port: 3000 }; cfg.port`
        const localObj = this.findLocal(doc, offset, nsName, false, path);
        if (localObj) {
          const declPath = pathAt(doc.program, localObj.start);
          const decl = [...declPath].reverse().find((n) => n.kind === 'VarDeclarator');
          if (decl?.kind === 'VarDeclarator' && decl.init) {
            let initExpr = decl.init;
            while (initExpr.kind === 'AsExpr' || initExpr.kind === 'SatisfiesExpr') initExpr = initExpr.expr;
            if (initExpr.kind === 'Object') {
              const prop = initExpr.props.find(
                (p) => p.kind === 'Prop' && !p.computed && p.key?.kind === 'Ident' && p.key.name === leaf.name,
              );
              if (prop?.kind === 'Prop' && prop.key) {
                const propType = inferLocalType && prop.value ? this.inferExprType(doc, prop.value, declPath) : undefined;
                return {
                  syms: [],
                  local: {
                    name: leaf.name,
                    type: propType,
                    start: prop.key.start,
                    end: prop.key.end,
                    isConst: localObj.isConst,
                    scopeNode: localObj.scopeNode,
                  },
                  range: { start: leaf.start, end: leaf.end },
                };
              }
            }
          }
        }
      }
      return undefined;
    }

    // Declaration name itself
    for (const sym of doc.info.symbols) {
      if (sym.nameStart <= offset && offset <= sym.nameEnd) {
        return { syms: [sym], range: { start: sym.nameStart, end: sym.nameEnd } };
      }
      for (const m of sym.members ?? []) {
        if (m.nameStart <= offset && offset <= m.nameEnd) {
          return { syms: [m], range: { start: m.nameStart, end: m.nameEnd } };
        }
      }
    }

    // Local binding (unless in type position)
    if (parent?.kind !== 'TypeNode') {
      const local = this.findLocal(doc, offset, leaf.name, inferLocalType, path);
      if (local) {
        return { syms: [], local, range: { start: leaf.start, end: leaf.end } };
      }
    }

    // Top-level, imported, or global symbol
    const syms = this.resolveName(doc, leaf.name);
    if (syms.length > 0) {
      return { syms, range: { start: leaf.start, end: leaf.end } };
    }

    return undefined;
  }

  /** Visual Studio Quick Info hover for the symbol or literal at `offset`. */
  hover(doc: Doc, offset: number): HoverInfo | undefined {
    const resolved = this.resolve(doc, offset, true);
    if (resolved) {
      if (resolved.moduleSpec) {
        const files = this.index.resolveModule(doc.info, resolved.moduleSpec);
        const exported = files[0]?.symbols.filter((s) => s.exported).map((s) => s.name) ?? [];
        const parts: string[] = [];
        if (files[0]?.relPath) parts.push(`File: \`${files[0].relPath}\``);
        if (exported.length > 0) {
          const shown = exported.slice(0, 8).map((n) => `\`${n}\``).join(', ');
          parts.push(`Exports: ${shown}${exported.length > 8 ? ', ...' : ''}`);
        }
        const docsUrl = resolved.moduleSpec.startsWith('node:')
          ? `https://nodejs.org/api/${resolved.moduleSpec.slice(5).split('/')[0]}.html`
          : undefined;
        return {
          signature: `module "${resolved.moduleSpec}"`,
          summary: parts.length > 0 ? parts.join('  \n') : undefined,
          docsUrl,
          range: resolved.range,
        };
      }
      if (resolved.syms.length > 0) {
        const sym = resolved.syms[0];
        let effectiveSym = sym;
        let valueSuffix = '';
        // On-demand return type inference for plain JS/MJS functions & methods without explicit `: ReturnType`
        if ((sym.kind === 'function' || sym.kind === 'method') && !sym.type && sym.uri === doc.uri) {
          const inferredRet = this.inferReturnType(doc, sym);
          if (inferredRet) effectiveSym = { ...sym, type: inferredRet };
        }
        // On-demand initializer type inference & literal preview for module-level `const`/`let`
        if ((sym.kind === 'constant' || sym.kind === 'variable') && sym.uri === doc.uri) {
          const declPath = pathAt(doc.program, sym.start);
          const decl = [...declPath].reverse().find((n) => n.kind === 'VarDeclarator');
          if (decl?.kind === 'VarDeclarator' && decl.init) {
            if (!sym.type) {
              const inferred = this.inferExprType(doc, decl.init, declPath);
              if (inferred) effectiveSym = { ...sym, type: inferred };
            }
            if (sym.kind === 'constant') {
              const preview = literalPreview(decl.init);
              if (preview) valueSuffix = ` = ${preview}`;
            }
          }
        }
        let summary = effectiveSym.summary;
        let notes = effectiveSym.notes;
        // Inherited docstring fallback for overriding methods
        if (!summary && effectiveSym.kind === 'method' && effectiveSym.container) {
          const baseMethod = this.overrideTarget(effectiveSym);
          if (baseMethod) {
            summary = baseMethod.summary;
            notes = baseMethod.notes;
          }
        }
        return {
          signature: `${formatSignature(effectiveSym)}${valueSuffix}`,
          summary,
          notes,
          deprecated: effectiveSym.deprecated,
          docsUrl: docsPage(effectiveSym),
          range: resolved.range,
        };
      }
      if (resolved.local) {
        const l = resolved.local;
        const prefix = l.isParam ? '(parameter)' : l.isConst ? 'const' : 'let';
        let valueSuffix = '';
        let summary: string | undefined;
        if (l.isConst) {
          const declPath = pathAt(doc.program, l.start);
          const decl = [...declPath].reverse().find((n) => n.kind === 'VarDeclarator');
          if (decl?.kind === 'VarDeclarator' && decl.id.kind === 'Ident' && decl.init) {
            const preview = literalPreview(decl.init);
            if (preview) valueSuffix = ` = ${preview}`;
          }
        } else if (l.isParam) {
          for (const s of doc.info.symbols) {
            if (s.start === l.scopeNode.start && s.notes?.params[l.name]) {
              summary = s.notes.params[l.name];
              break;
            }
            for (const m of s.members ?? []) {
              if (m.start === l.scopeNode.start && m.notes?.params[l.name]) {
                summary = m.notes.params[l.name];
                break;
              }
            }
            if (summary) break;
          }
        }
        return {
          signature: `${prefix} ${l.name}${l.type ? `: ${l.type}` : ''}${valueSuffix}`,
          summary,
          range: resolved.range,
        };
      }
    }

    // Fallback hovers for `this`, `super`, object literal property keys, and namespace imports
    const path = pathAt(doc.program, offset);
    const leaf = path[path.length - 1];
    if (!leaf) return undefined;
    if (leaf.kind === 'This') {
      const thisType = this.inferExprType(doc, leaf, path);
      if (thisType) {
        const owner = this.resolveTypeSym(thisType);
        return {
          signature: `this: ${owner?.name ?? thisType}`,
          summary: owner?.summary,
          range: { start: leaf.start, end: leaf.end },
        };
      }
    }
    if (leaf.kind === 'Super') {
      for (let i = path.length - 1; i >= 0; i--) {
        const n = path[i];
        if ((n.kind === 'ClassDecl' || n.kind === 'ClassExpr') && n.superClass?.kind === 'Ident') {
          const baseSym = this.resolveTypeSym(n.superClass.name);
          return {
            signature: `super: ${baseSym?.name ?? n.superClass.name}`,
            summary: baseSym?.summary,
            range: { start: leaf.start, end: leaf.end },
          };
        }
      }
    }
    const parent = path[path.length - 2];
    if (leaf.kind === 'Ident' && parent?.kind === 'Prop' && parent.key === leaf && !parent.computed) {
      const valType = parent.value ? this.inferExprType(doc, parent.value, path) : undefined;
      return {
        signature: `(property) ${leaf.name}${valType ? `: ${valType}` : ''}`,
        range: { start: leaf.start, end: leaf.end },
      };
    }
    if (leaf.kind === 'Ident') {
      const modImp = doc.info.imports.find((i) => i.local === leaf.name && (i.imported === '*' || i.imported === 'default'));
      if (modImp) {
        const sig = modImp.imported === '*'
          ? `import * as ${leaf.name} from '${modImp.specifier}'`
          : `import ${leaf.name} from '${modImp.specifier}'`;
        const docsUrl = modImp.specifier.startsWith('node:')
          ? `https://nodejs.org/api/${modImp.specifier.slice(5).split('/')[0]}.html`
          : undefined;
        return {
          signature: sig,
          docsUrl,
          range: { start: leaf.start, end: leaf.end },
        };
      }
    }
    return undefined;
  }

  /** Finds the base class/interface method that `sym` overrides or implements. */
  overrideTarget(sym: Sym): Sym | undefined {
    if (sym.kind !== 'method' || !sym.container) return undefined;
    const owner = this.index.findFqn(sym.container)[0];
    if (!owner?.bases?.length) return undefined;
    for (const baseName of owner.bases) {
      const base = this.index.findType(baseName);
      if (base) {
        const m = this.index.member(base, sym.name);
        if (m && m.fqn !== sym.fqn) return m;
      }
    }
    return undefined;
  }

  /** Completions at `offset`: import aliases, member completions, locals, imports, globals, keywords, auto-imports. */
  complete(doc: Doc, offset: number): CompletionItemInfo[] {
    const path = pathAt(doc.program, offset);
    const items: CompletionItemInfo[] = [];
    const seen = new Set<string>();

    // Import specifier completion: `tsconfig.json` `paths` aliases, relative workspace modules, and `node:*` built-ins
    const lineStart = doc.src.lastIndexOf('\n', Math.max(0, offset - 1)) + 1;
    const lineBefore = doc.src.slice(lineStart, offset);
    const importSpecMatch = /(?:from\s+|import\s*\(?\s*)['"]([^'"]*)$/.exec(lineBefore);
    if (importSpecMatch) {
      const MAX_IMPORT_PATHS = 100;
      const typed = importSpecMatch[1];
      const paths = this.index.tsconfig.paths;
      if (paths) {
        const base = this.index.tsconfig.baseUrl
          ? this.index.tsconfig.baseUrl.replace(/^\.\//, '').replace(/\/$/, '')
          : '';
        for (const [pattern, targets] of Object.entries(paths)) {
          if (items.length >= MAX_IMPORT_PATHS) break;
          if (pattern.endsWith('/*')) {
            const aliasPrefix = pattern.slice(0, -1);
            for (const target of targets) {
              const rawPrefix = target.replace(/^\.\//, '').replace(/\*$/, '');
              const targetPrefix = base && base !== '.' ? `${base}/${rawPrefix}` : rawPrefix;
              for (const file of this.index.files.values()) {
                if (items.length >= MAX_IMPORT_PATHS) break;
                if (file.isDts || !file.moduleKey || !file.moduleKey.startsWith(targetPrefix)) continue;
                const spec = `${aliasPrefix}${file.moduleKey.slice(targetPrefix.length)}`;
                if (typed && !spec.startsWith(typed)) continue;
                if (seen.has(spec)) continue;
                seen.add(spec);
                items.push({ label: spec, kind: 'module', detail: file.relPath });
              }
            }
          } else if ((!typed || pattern.startsWith(typed)) && !seen.has(pattern)) {
            seen.add(pattern);
            items.push({ label: pattern, kind: 'module', detail: targets[0] });
          }
        }
      }
      if (!typed || typed.startsWith('.')) {
        for (const file of this.index.files.values()) {
          if (items.length >= MAX_IMPORT_PATHS) break;
          if (file.isDts || file.uri === doc.uri || !file.relPath) continue;
          const relSpec = relativeImportSpecifier(doc.info.relPath, file.relPath);
          if (typed && !relSpec.startsWith(typed)) continue;
          if (seen.has(relSpec)) continue;
          seen.add(relSpec);
          items.push({ label: relSpec, kind: 'module', detail: file.relPath });
        }
      }
      if (!typed || 'node:'.startsWith(typed) || typed.startsWith('node:')) {
        for (const mod of [
          'node:assert', 'node:buffer', 'node:child_process', 'node:crypto', 'node:events',
          'node:fs', 'node:fs/promises', 'node:http', 'node:https', 'node:os',
          'node:path', 'node:stream', 'node:test', 'node:timers/promises', 'node:url', 'node:util',
        ]) {
          if (typed && !mod.startsWith(typed)) continue;
          if (seen.has(mod)) continue;
          seen.add(mod);
          items.push({ label: mod, kind: 'module', detail: 'Node.js built-in module' });
        }
      }
      if (items.length > 0) return items;
    }

    // Named import/re-export completion: `import { | } from './mod'`
    const lineEndIdx = doc.src.indexOf('\n', offset);
    const fullLine = doc.src.slice(lineStart, lineEndIdx >= 0 ? lineEndIdx : doc.src.length);
    const col = offset - lineStart;
    const namedImportMatch = /^\s*(?:import|export)\s+(?:type\s+)?\{([^}]*)\}\s*from\s*['"]([^'"]+)['"]/.exec(fullLine);
    if (namedImportMatch) {
      const braceOpen = fullLine.indexOf('{');
      const braceClose = fullLine.indexOf('}', braceOpen + 1);
      if (col > braceOpen && col <= braceClose) {
        const spec = namedImportMatch[2];
        for (const f of this.index.resolveModule(doc.info, spec)) {
          for (const s of f.symbols) {
            if (!s.exported || seen.has(s.name)) continue;
            seen.add(s.name);
            items.push({ label: s.name, kind: s.kind, detail: s.type ?? f.relPath, sym: s, deprecated: s.deprecated });
          }
        }
        for (const prefix of nodeModulePrefixes(spec)) {
          for (const s of this.index.moduleExports(prefix)) {
            if (seen.has(s.name)) continue;
            seen.add(s.name);
            items.push({ label: s.name, kind: s.kind, detail: s.type ?? spec, sym: s, deprecated: s.deprecated });
          }
        }
        if (items.length > 0) return items;
      }
    }

    // Check member access completion: `obj.` or `obj.pr`
    let memberNode: MemberExpr | undefined;
    for (let i = path.length - 1; i >= 0; i--) {
      const n = path[i];
      if (n.kind === 'Member' && !n.computed && offset >= n.dotEnd) {
        memberNode = n;
        break;
      }
    }

    if (memberNode) {
      const objType = this.inferExprType(doc, memberNode.object, path);
      if (objType) {
        const owner = this.resolveTypeSym(objType);
        if (owner) {
          for (const m of this.index.membersOf(owner)) {
            if (seen.has(m.name)) continue;
            seen.add(m.name);
            items.push({
              label: m.name,
              kind: m.kind,
              detail: m.type,
              sym: m,
              deprecated: m.deprecated,
            });
          }
        }
      }
      // Namespace or default module import completion: `fs.`, `assert.`
      if (memberNode.object.kind === 'Ident') {
        const objName = memberNode.object.name;
        const imp = doc.info.imports.find((i) => i.local === objName && (i.imported === '*' || i.imported === 'default'));
        if (imp) {
          if (imp.imported === '*') {
            for (const f of this.index.resolveModule(doc.info, imp.specifier)) {
              for (const s of f.symbols) {
                if (!s.exported || seen.has(s.name)) continue;
                seen.add(s.name);
                items.push({ label: s.name, kind: s.kind, detail: s.type, sym: s, deprecated: s.deprecated });
              }
            }
          }
          // `declare module 'node:...'` (O(1) via byModulePrefix)
          for (const prefix of nodeModulePrefixes(imp.specifier)) {
            for (const s of this.index.moduleExports(prefix)) {
              if (seen.has(s.name)) continue;
              seen.add(s.name);
              items.push({ label: s.name, kind: s.kind, detail: s.type, sym: s, deprecated: s.deprecated });
            }
          }
        }
      }
      return items;
    }

    // Locals
    for (const l of this.localsAt(doc, offset)) {
      if (seen.has(l.name)) continue;
      seen.add(l.name);
      items.push({ label: l.name, kind: l.isConst ? 'constant' : 'variable', detail: l.type });
    }

    // Same-file symbols
    for (const s of doc.info.symbols) {
      if (seen.has(s.name)) continue;
      seen.add(s.name);
      items.push({ label: s.name, kind: s.kind, detail: s.type, sym: s, deprecated: s.deprecated });
    }

    // Imported names
    for (const imp of doc.info.imports) {
      if (seen.has(imp.local)) continue;
      seen.add(imp.local);
      const resolved = this.resolveName(doc, imp.local)[0];
      items.push({ label: imp.local, kind: resolved?.kind ?? 'variable', detail: resolved?.type ?? imp.specifier, sym: resolved });
    }

    // Prefix typed before caret so workspace auto-import completion stays O(1) via first-char buckets
    let pStart = offset;
    while (pStart > 0 && /[\w$]/.test(doc.src[pStart - 1])) pStart--;
    const prefix = doc.src.slice(pStart, offset).toLowerCase();
    const firstChar = prefix[0];

    // Global `.d.ts` stubs (bucketed by first char)
    for (const s of this.index.globalCandidates(firstChar)) {
      if (seen.has(s.name)) continue;
      if (prefix && !s.name.toLowerCase().startsWith(prefix)) continue;
      seen.add(s.name);
      items.push({ label: s.name, kind: s.kind, detail: s.type, sym: s, deprecated: s.deprecated });
    }

    // Exported workspace auto-import candidates (bucketed by first char, capped at 50)
    let autoImportCount = 0;
    const MAX_AUTO_IMPORTS = 50;
    for (const s of this.index.exportCandidates(firstChar)) {
      if (autoImportCount >= MAX_AUTO_IMPORTS) break;
      if (s.uri === doc.uri || seen.has(s.name)) continue;
      if (prefix && !s.name.toLowerCase().startsWith(prefix)) continue;
      const targetFile = this.index.files.get(s.uri);
      if (!targetFile) continue;
      seen.add(s.name);
      autoImportCount++;
      const spec = relativeImportSpecifier(doc.info.relPath, targetFile.relPath);
      items.push({
        label: s.name,
        kind: s.kind,
        detail: `Auto-import from '${spec}'`,
        sym: s,
        deprecated: s.deprecated,
        autoImport: {
          specifier: spec,
          name: s.name,
          isDefault: s.isDefaultExport,
        },
      });
    }

    // Keywords
    for (const kw of KEYWORDS) {
      if (!seen.has(kw)) {
        seen.add(kw);
        items.push({ label: kw, kind: 'keyword' });
      }
    }

    return items;
  }

  /** Signature help inside a function/method/constructor call. */
  signatureHelp(doc: Doc, offset: number): SignatureHelpInfo | undefined {
    const path = pathAt(doc.program, offset);
    let call: CallExpr | NewExpr | undefined;
    for (let i = path.length - 1; i >= 0; i--) {
      const n = path[i];
      if ((n.kind === 'Call' || n.kind === 'New') && n.argsStart !== undefined && offset >= n.argsStart && offset <= n.end) {
        call = n;
        break;
      }
    }
    if (!call) return undefined;

    let sym: Sym | undefined;
    if (call.kind === 'New') {
      if (call.callee.kind === 'Ident') {
        const cls = this.resolveTypeSym(call.callee.name) ?? this.resolveName(doc, call.callee.name)[0];
        if (cls) {
          sym = this.index.member(cls, 'constructor');
        }
        if (!sym) {
          const ctorIface = this.index.findType(`${call.callee.name}Constructor`);
          if (ctorIface) sym = this.index.member(ctorIface, 'new');
        }
      }
    } else if (call.callee.kind === 'Ident') {
      sym = this.resolveName(doc, call.callee.name)[0];
    } else if (call.callee.kind === 'Member' && !call.callee.computed && call.callee.property.kind === 'Ident') {
      const propName = call.callee.property.name;
      const objType = this.inferExprType(doc, call.callee.object, path);
      const owner = objType ? this.resolveTypeSym(objType) : undefined;
      sym = owner ? this.index.member(owner, propName) : undefined;
      if (!sym && call.callee.object.kind === 'Ident') {
        const nsName = call.callee.object.name;
        const imp = doc.info.imports.find((i) => i.local === nsName && (i.imported === '*' || i.imported === 'default'));
        if (imp) {
          if (imp.imported === '*') {
            for (const f of this.index.resolveModule(doc.info, imp.specifier)) {
              const found = f.symbols.find((s) => s.name === propName);
              if (found) {
                sym = found;
                break;
              }
            }
          }
          if (!sym) sym = this.findDeclaredModuleMember(imp.specifier, propName)[0];
        }
      }
    }
    if (!sym?.params) return undefined;

    let activeParam = 0;
    for (const arg of call.args) {
      if (offset > arg.end) activeParam++;
    }
    if (activeParam >= sym.params.length && sym.params.length > 0) {
      activeParam = sym.params.length - 1;
    }

    return {
      label: formatSignature(sym),
      params: sym.params.map((p) => ({
        label: `${p.rest ? '...' : ''}${p.name}${p.optional ? '?' : ''}${p.type ? `: ${p.type}` : ''}`,
        doc: sym?.notes?.params[p.name],
      })),
      activeParam,
      summary: sym.summary,
    };
  }

  /** Finds references in the current document (for single-file rename and cross-file references). */
  referencesInDoc(doc: Doc, targetName: string, scopeNode?: Node): { uri: string; start: number; end: number }[] {
    const out: { uri: string; start: number; end: number }[] = [];
    const root = scopeNode ?? doc.program;
    walkWithPath(root, (node, path) => {
      if ((node.kind === 'Ident' || node.kind === 'PrivateIdent') && node.name === targetName) {
        if (scopeNode) {
          const parent = path[path.length - 2];
          // Do not treat `obj.name` or non-shorthand `{ name: 1 }` as references to a local variable `name`.
          if (parent?.kind === 'Member' && !parent.computed && parent.property === node) return;
          if (parent?.kind === 'Prop' && !parent.computed && !parent.shorthand && parent.key === node) return;
        }
        out.push({ uri: doc.uri, start: node.start, end: node.end });
      }
    });
    return out;
  }

  /** Document highlights with read/write classification (single-pass). */
  highlights(doc: Doc, offset: number): HighlightInfo[] {
    const resolved = this.resolve(doc, offset);
    const name = resolved?.local?.name ?? resolved?.syms[0]?.name;
    if (!name) return [];
    const isLocal = Boolean(resolved?.local);
    const root = resolved?.local?.scopeNode ?? doc.program;
    const out: HighlightInfo[] = [];
    walkWithPath(root, (node, path) => {
      if ((node.kind !== 'Ident' && node.kind !== 'PrivateIdent') || node.name !== name) return;
      const parent = path[path.length - 2];
      if (isLocal) {
        if (parent?.kind === 'Member' && !parent.computed && parent.property === node) return;
        if (parent?.kind === 'Prop' && !parent.computed && !parent.shorthand && parent.key === node) return;
      }
      const isWrite =
        (parent?.kind === 'Assign' && parent.left === node) ||
        (parent?.kind === 'Update' && parent.operand === node) ||
        (parent?.kind === 'VarDeclarator' && parent.id === node) ||
        (parent?.kind === 'Param' && parent.pattern === node);
      out.push({ start: node.start, end: node.end, write: isWrite || undefined });
    });
    return out;
  }

  /** Resolves the type declaration `Sym` of the symbol or expression at `offset` (for Go to Type Definition). */
  typeOfAt(doc: Doc, offset: number): Sym | undefined {
    const resolved = this.resolve(doc, offset, true);
    if (!resolved) return undefined;
    let typeName = resolved.local?.type ?? resolved.syms[0]?.type;
    const sym = resolved.syms[0];
    if (!typeName && sym && (sym.kind === 'constant' || sym.kind === 'variable') && sym.uri === doc.uri) {
      const declPath = pathAt(doc.program, sym.start);
      const decl = [...declPath].reverse().find((n) => n.kind === 'VarDeclarator');
      if (decl?.kind === 'VarDeclarator' && decl.init) {
        typeName = this.inferExprType(doc, decl.init, declPath);
      }
    }
    return typeName ? this.resolveTypeSym(typeName) : undefined;
  }

  /** Direct and transitive supertypes (classes & interfaces) of `sym`. */
  supertypesOf(sym: Sym): Sym[] {
    const seen = new Set<string>([sym.fqn]);
    const out: Sym[] = [];
    const queue: Sym[] = [sym];
    while (queue.length > 0) {
      const cur = queue.shift()!;
      for (const baseName of cur.bases ?? []) {
        const base = this.index.findType(baseName);
        if (base && !seen.has(base.fqn)) {
          seen.add(base.fqn);
          out.push(base);
          queue.push(base);
        }
      }
    }
    return out;
  }

  /** Outgoing calls made from within `sym`'s body. */
  outgoingCalls(doc: Doc, sym: Sym): CallSiteInfo[] {
    const out: CallSiteInfo[] = [];
    walkWithPath(doc.program, (node, path) => {
      if (node.end < sym.start || node.start > sym.end) return false;
      if ((node.kind === 'Call' || node.kind === 'New') && node.start >= sym.start && node.end <= sym.end) {
        const target = node.callee.kind === 'Member' ? node.callee.property : node.callee;
        const callPath = node.callee.kind === 'Member' ? [...path, node.callee, target] : [...path, target];
        const resolved = this.resolve(doc, target.start, false, callPath);
        const callee = resolved?.syms[0];
        if (callee && callee.fqn !== sym.fqn) {
          out.push({ callee, span: { start: node.callee.start, end: node.callee.end } });
        }
      }
    });
    return out;
  }

  /** Incoming call sites in `doc` that call `targetSym`. */
  incomingCalls(doc: Doc, targetSym: Sym): IncomingCallInfo[] {
    const out: IncomingCallInfo[] = [];
    const enclosingAt = (offset: number): Sym | undefined => {
      for (const s of doc.info.symbols) {
        if (s.start <= offset && offset <= s.end) {
          for (const m of s.members ?? []) {
            if (m.start <= offset && offset <= m.end) return m;
          }
          return s;
        }
      }
      return undefined;
    };
    walkWithPath(doc.program, (node, path) => {
      if (node.kind !== 'Call' && node.kind !== 'New') return;
      const ident = node.callee.kind === 'Ident'
        ? node.callee
        : node.callee.kind === 'Member' && !node.callee.computed && node.callee.property.kind === 'Ident'
          ? node.callee.property
          : undefined;
      if (!ident || ident.name !== targetSym.name) return;
      const callPath = node.callee.kind === 'Member' ? [...path, node.callee, ident] : [...path, ident];
      const resolved = this.resolve(doc, ident.start, false, callPath);
      if (resolved?.syms.some((s) => s.fqn === targetSym.fqn)) {
        out.push({ caller: enclosingAt(node.start), span: { start: ident.start, end: ident.end } });
      }
    });
    return out;
  }

  /** Semantic tokens for a document (or optional range). */
  semanticTokens(doc: Doc, range?: Span): SemanticTokenInfo[] {
    const tokens: SemanticTokenInfo[] = [];
    const seenStart = new Set<number>();
    const push = (start: number, length: number, type: typeof TOKEN_TYPES[number], modifiers: (typeof TOKEN_MODIFIERS[number])[] = []): void => {
      if (length <= 0 || seenStart.has(start)) return;
      if (range && (start + length < range.start || start > range.end)) return;
      seenStart.add(start);
      tokens.push({ start, length, type, modifiers });
    };

    const kindMap: Partial<Record<SymKind, typeof TOKEN_TYPES[number]>> = {
      class: 'class',
      interface: 'interface',
      typeAlias: 'type',
      enum: 'enum',
      enumMember: 'enumMember',
      namespace: 'namespace',
      function: 'function',
      method: 'method',
      property: 'property',
      constant: 'variable',
      variable: 'variable',
    };

    for (const sym of doc.info.symbols) {
      const mods: (typeof TOKEN_MODIFIERS[number])[] = ['declaration'];
      if (sym.modifiers?.includes('readonly') || sym.kind === 'constant') mods.push('readonly');
      if (sym.modifiers?.includes('static')) mods.push('static');
      if (sym.async) mods.push('async');
      if (sym.deprecated) mods.push('deprecated');
      const t = kindMap[sym.kind];
      if (t) push(sym.nameStart, sym.nameEnd - sym.nameStart, t, mods);
      for (const m of sym.members ?? []) {
        const mMods: (typeof TOKEN_MODIFIERS[number])[] = ['declaration'];
        if (m.modifiers?.includes('readonly')) mMods.push('readonly');
        if (m.modifiers?.includes('static')) mMods.push('static');
        if (m.async) mMods.push('async');
        if (m.deprecated) mMods.push('deprecated');
        const mt = kindMap[m.kind];
        if (mt) push(m.nameStart, m.nameEnd - m.nameStart, mt, mMods);
      }
    }

    // Emit parameter and local `const` declarations (pruning subtrees outside `range`)
    const emitPattern = (pat: Pattern, type: typeof TOKEN_TYPES[number], mods: (typeof TOKEN_MODIFIERS[number])[]): void => {
      const list: LocalBinding[] = [];
      collectPatternBindings(pat, list, pat);
      for (const b of list) push(b.start, b.end - b.start, type, mods);
    };
    walk(doc.program, (node) => {
      if (range && (node.end < range.start || node.start > range.end)) return false;
      if (isFnNode(node)) {
        for (const p of node.params) emitPattern(p.pattern, 'parameter', ['declaration']);
      } else if (node.kind === 'Catch' && node.param) {
        emitPattern(node.param, 'parameter', ['declaration']);
      } else if (node.kind === 'VarDecl' && node.declKind === 'const') {
        for (const d of node.decls) emitPattern(d.id, 'variable', ['declaration', 'readonly']);
      }
    });

    tokens.sort((a, b) => a.start - b.start);
    return tokens;
  }

  /** Inlay hints: parameter names at call sites, inferred variable types, inferred return types. */
  inlayHints(doc: Doc, opts: InlayHintOptions, range?: Span): InlayHintInfo[] {
    const hints: InlayHintInfo[] = [];
    walkWithPath(doc.program, (node, path) => {
      if (range && (node.end < range.start || node.start > range.end)) return false;
      if (opts.parameterNames !== 'none' && (node.kind === 'Call' || node.kind === 'New') && node.args.length > 0) {
        let sym: Sym | undefined;
        if (node.kind === 'New') {
          if (node.callee.kind === 'Ident') {
            const cls = this.resolveTypeSym(node.callee.name) ?? this.resolveName(doc, node.callee.name)[0];
            if (cls) sym = this.index.member(cls, 'constructor');
            if (!sym) {
              const ctorIface = this.index.findType(`${node.callee.name}Constructor`);
              if (ctorIface) sym = this.index.member(ctorIface, 'new');
            }
          }
        } else if (node.callee.kind === 'Ident') {
          sym = this.resolveName(doc, node.callee.name)[0];
        } else if (node.callee.kind === 'Member' && !node.callee.computed && node.callee.property.kind === 'Ident') {
          const propName = node.callee.property.name;
          const objType = this.inferExprType(doc, node.callee.object, path);
          const owner = objType ? this.resolveTypeSym(objType) : undefined;
          sym = owner ? this.index.member(owner, propName) : undefined;
        }
        if (sym?.params?.length) {
          for (let i = 0; i < node.args.length && i < sym.params.length; i++) {
            const arg = node.args[i];
            const param = sym.params[i];
            if (!param.name || param.name === '{...}' || arg.kind === 'Spread') continue;
            if (arg.kind === 'Ident' && arg.name === param.name) continue;
            if (opts.parameterNames === 'literals' && arg.kind !== 'Literal') continue;
            hints.push({
              offset: arg.start,
              label: `${param.name}:`,
              kind: 'parameter',
              paddingRight: true,
            });
          }
        }
      }
      if (opts.variableTypes && node.kind === 'VarDeclarator' && !node.type && node.id.kind === 'Ident' && node.init) {
        const inferred = this.inferExprType(doc, node.init, path);
        if (inferred) {
          hints.push({
            offset: node.id.end,
            label: `: ${inferred}`,
            kind: 'type',
            edit: doc.isTs ? { start: node.id.end, end: node.id.end, text: `: ${inferred}` } : undefined,
          });
        }
      }
      if (opts.returnTypes && (node.kind === 'FunctionDecl' || node.kind === 'MethodDef') && !node.returnType && node.body) {
        const retTypes = new Set<string>();
        const prefixPath = path.slice();
        walkWithPath(node.body, (inner, subPath) => {
          if (inner !== node.body && isFnNode(inner)) return false;
          if (inner.kind === 'Return' && inner.arg) {
            const t = this.inferExprType(doc, inner.arg, [...prefixPath, ...subPath]);
            if (t) retTypes.add(t);
          }
        });
        if (retTypes.size > 0) {
          const union = [...retTypes].join(' | ');
          const finalType = node.async ? `Promise<${union}>` : union;
          const insertAt = node.body.start;
          // Place right before `{` (after `)`)
          let parenEnd = insertAt;
          while (parenEnd > node.start && doc.src[parenEnd - 1] !== ')') parenEnd--;
          if (parenEnd > node.start) {
            hints.push({
              offset: parenEnd,
              label: `: ${finalType}`,
              kind: 'type',
              edit: doc.isTs ? { start: parenEnd, end: parenEnd, text: `: ${finalType}` } : undefined,
            });
          }
        }
      }
    });
    return hints;
  }

  /** Fuzzy workspace symbol search (`GrSe` matches `GreeterService`). */
  workspaceSymbols(query: string, limit = 100): Sym[] {
    const q = query.trim().toLowerCase();
    const out: Sym[] = [];
    for (const file of this.index.files.values()) {
      if (file.isDts) continue;
      for (const sym of file.symbols) {
        if (!q || fuzzyMatch(sym.name.toLowerCase(), q) || fuzzyMatch(sym.fqn.toLowerCase(), q)) {
          out.push(sym);
          if (out.length >= limit) return out;
        }
        for (const m of sym.members ?? []) {
          if (!q || fuzzyMatch(m.name.toLowerCase(), q) || fuzzyMatch(m.fqn.toLowerCase(), q)) {
            out.push(m);
            if (out.length >= limit) return out;
          }
        }
      }
    }
    return out;
  }
}

export function fuzzyMatch(target: string, query: string): boolean {
  let ti = 0;
  for (let qi = 0; qi < query.length; qi++) {
    const idx = target.indexOf(query[qi], ti);
    if (idx === -1) return false;
    ti = idx + 1;
  }
  return true;
}

export function relativeImportSpecifier(fromRelPath: string, toRelPath: string): string {
  const fromParts = fromRelPath.replace(/\\/g, '/').split('/').slice(0, -1);
  const toClean = toRelPath.replace(/\\/g, '/').replace(/\.d\.[cm]?ts$/i, '').replace(/\.[cm]?[jt]sx?$/i, '').replace(/\/index$/i, '');
  const toParts = toClean.split('/');
  let common = 0;
  while (common < fromParts.length && common < toParts.length && fromParts[common] === toParts[common]) {
    common++;
  }
  const ups = fromParts.length - common;
  const rel = [...Array(ups).fill('..'), ...toParts.slice(common)].join('/');
  return rel.startsWith('.') ? rel : `./${rel}`;
}
