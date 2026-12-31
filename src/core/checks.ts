/**
 * Conservative, scope- and role-aware semantic diagnostics for JavaScript &
 * TypeScript (O(n) single-pass).
 *
 * Every rule follows "say nothing rather than guess" and supports inline
 * suppression via `// openjs-ignore [code]` and `// openjs-ignore-next-line [code]`.
 */
import {
  eachChild, walkWithPath,
  type ArrowFunction, type ClassDecl, type ClassExpr, type Expr, type FunctionDecl,
  type FunctionExpr, type MethodDef, type Node, type Pattern, type Span, type Stmt, type TypeParam,
} from './ast';
import type { Doc, Service } from './service';

export type ProblemSeverity = 'error' | 'warning' | 'information' | 'hint';
export type ProblemTag = 'unnecessary' | 'deprecated';

export interface Problem extends Span {
  code: string;
  message: string;
  severity: ProblemSeverity;
  tag?: ProblemTag;
}

type BindingKind = 'import' | 'variable' | 'function' | 'class' | 'interface' | 'type' | 'enum' | 'namespace';

const GLOBAL_AUGMENT_INTERFACES = new Set([
  'Window', 'Document', 'GlobalThis', 'Array', 'ReadonlyArray', 'String', 'Number',
  'Object', 'Function', 'Promise', 'Map', 'Set', 'WeakMap', 'WeakSet', 'Error',
  'RegExp', 'Date', 'Math', 'JSON', 'Symbol', 'ImportMeta', 'ProcessEnv', 'NodeJS',
  'HTMLElementTagNameMap', 'WindowEventMap', 'DocumentEventMap',
]);

interface Binding {
  name: string;
  kind: BindingKind;
  start: number;
  end: number;
  exported: boolean;
  reads: number;
  selfSpan?: Span;
  restSibling?: boolean;
  isUsing?: boolean;
}

interface Scope {
  kind: 'module' | 'function' | 'block';
  parent?: Scope;
  hoistTarget: Scope;
  bindings: Map<string, Binding[]>;
  hasDynamicLookup: boolean;
}

const JSDOC_IDENT_RE = /[A-Za-z_$][\w$]*/g;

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

/** Collects identifier names referenced inside JSDoc type expressions (`{Type}`) and `@see`/`{@link}`. */
function collectJsDocReferencedNames(doc: Doc): Set<string> {
  const names = new Set<string>();
  for (const c of doc.comments) {
    if (c.kind !== 'jsdoc' && !(c.kind === 'block' && c.text.startsWith('/**'))) continue;
    // Extract words inside `{...}` type blocks and `@see` / `@link` / `@import` tags.
    let depth = 0;
    let braceStart = -1;
    for (let i = 0; i < c.text.length; i++) {
      const ch = c.text[i];
      if (ch === '{') {
        if (depth === 0) braceStart = i + 1;
        depth++;
      } else if (ch === '}' && depth > 0) {
        depth--;
        if (depth === 0 && braceStart >= 0) {
          const inner = c.text.slice(braceStart, i);
          for (const m of inner.matchAll(JSDOC_IDENT_RE)) names.add(m[0]);
          braceStart = -1;
        }
      }
    }
    for (const m of c.text.matchAll(/@(?:see|link|augments|extends|implements)\s+([A-Za-z_$][\w$]*)/g)) {
      names.add(m[1]);
    }
  }
  return names;
}

function createScope(kind: Scope['kind'], parent?: Scope): Scope {
  const scope: Scope = {
    kind,
    parent,
    hoistTarget: undefined as unknown as Scope,
    bindings: new Map(),
    hasDynamicLookup: false,
  };
  scope.hoistTarget = kind === 'block' && parent ? parent.hoistTarget : scope;
  return scope;
}

function addBinding(scope: Scope, binding: Binding): void {
  const list = scope.bindings.get(binding.name);
  if (list) list.push(binding);
  else scope.bindings.set(binding.name, [binding]);
}

function recordRead(scope: Scope, name: string, offset: number): void {
  for (let s: Scope | undefined = scope; s; s = s.parent) {
    const list = s.bindings.get(name);
    if (!list) continue;
    for (const b of list) {
      if (b.selfSpan && offset >= b.selfSpan.start && offset < b.selfSpan.end) {
        continue;
      }
      b.reads++;
    }
    return;
  }
}

function markScopeChainUsed(scope: Scope): void {
  for (let s: Scope | undefined = scope; s; s = s.parent) {
    s.hasDynamicLookup = true;
  }
}

function containsDirectBreak(node: Node, insideInnerBreakable = false): boolean {
  if (node.kind === 'Break') {
    return !insideInnerBreakable || Boolean(node.label);
  }
  if (
    node.kind === 'FunctionDecl'
    || node.kind === 'FunctionExpr'
    || node.kind === 'ArrowFunction'
    || node.kind === 'MethodDef'
    || node.kind === 'ClassDecl'
    || node.kind === 'ClassExpr'
    || node.kind === 'StaticBlock'
  ) {
    return false;
  }
  const nextInner = insideInnerBreakable
    || node.kind === 'While'
    || node.kind === 'DoWhile'
    || node.kind === 'For'
    || node.kind === 'ForIn'
    || node.kind === 'ForOf'
    || node.kind === 'Switch';
  let found = false;
  eachChild(node, (child) => {
    if (!found && containsDirectBreak(child, nextInner)) found = true;
  });
  return found;
}

function alwaysTerminates(stmt: Stmt): boolean {
  switch (stmt.kind) {
    case 'Return':
    case 'Throw':
    case 'Break':
    case 'Continue':
      return true;
    case 'Block':
      return stmt.body.some(alwaysTerminates);
    case 'If':
      return Boolean(stmt.alternate) && alwaysTerminates(stmt.consequent) && alwaysTerminates(stmt.alternate!);
    case 'Try':
      if (stmt.finalizer && alwaysTerminates(stmt.finalizer)) return true;
      return alwaysTerminates(stmt.block) && (!stmt.handler || alwaysTerminates(stmt.handler.body));
    case 'While':
    case 'DoWhile':
      return stmt.test.kind === 'Literal'
        && stmt.test.type === 'boolean'
        && stmt.test.raw === 'true'
        && !containsDirectBreak(stmt.body);
    case 'For':
      return !stmt.test && !containsDirectBreak(stmt.body);
    case 'Switch': {
      const hasDefault = stmt.cases.some((c) => !c.test);
      if (!hasDefault) return false;
      const stmtTerminatesNoBreak = (s: Stmt): boolean => {
        if (containsDirectBreak(s)) return false;
        switch (s.kind) {
          case 'Return':
          case 'Throw':
            return true;
          case 'Block':
            return listTerminatesNoBreak(s.body);
          case 'If':
            return Boolean(s.alternate) && stmtTerminatesNoBreak(s.consequent) && stmtTerminatesNoBreak(s.alternate!);
          case 'Try':
            if (s.finalizer && stmtTerminatesNoBreak(s.finalizer)) return true;
            return stmtTerminatesNoBreak(s.block) && (!s.handler || stmtTerminatesNoBreak(s.handler.body));
          case 'Switch':
            return alwaysTerminates(s);
          default:
            return false;
        }
      };
      const listTerminatesNoBreak = (stmts: readonly Stmt[]): boolean => {
        for (const s of stmts) {
          if (containsDirectBreak(s)) return false;
          if (stmtTerminatesNoBreak(s)) return true;
        }
        return false;
      };
      for (let i = 0; i < stmt.cases.length; i++) {
        const c = stmt.cases[i];
        if (c.consequent.length === 0) {
          // Empty case falling through into the next case is valid unless it's the last case.
          if (i === stmt.cases.length - 1) return false;
          continue;
        }
        if (!listTerminatesNoBreak(c.consequent)) return false;
      }
      return true;
    }
    default:
      return false;
  }
}

/** Checks for unused `#private` and conservative TS `private` members inside a class body. */
function checkUnusedPrivateMembers(cls: ClassDecl | ClassExpr, raw: Problem[]): void {
  interface PrivMember {
    name: string;
    isHash: boolean;
    kind: 'field' | 'method';
    start: number;
    end: number;
    used: boolean;
  }

  const members = new Map<string, PrivMember>();
  const register = (key: string, m: PrivMember): void => {
    if (!members.has(key)) members.set(key, m);
  };

  for (const m of cls.members) {
    if (m.kind === 'StaticBlock' || m.kind === 'IndexSignature') continue;
    if (m.decorators && m.decorators.length > 0) continue;
    if (m.computed) continue;

    if (m.name.kind === 'PrivateIdent') {
      const name = m.name.name;
      if (name.startsWith('#_')) continue;
      register(name, {
        name,
        isHash: true,
        kind: m.kind === 'FieldDef' ? 'field' : 'method',
        start: m.name.start,
        end: m.name.end,
        used: false,
      });
    } else if (
      m.name.kind === 'Ident'
      && m.modifiers.includes('private')
      && !m.name.name.startsWith('_')
      && (m.kind === 'FieldDef' || m.methodKind !== 'constructor')
    ) {
      const name = m.name.name;
      register(`ts:${name}`, {
        name,
        isHash: false,
        kind: m.kind === 'FieldDef' ? 'field' : 'method',
        start: m.name.start,
        end: m.name.end,
        used: false,
      });
    }

    // TS private constructor parameter properties: `constructor(private foo: number) {}`
    if (m.kind === 'MethodDef' && m.methodKind === 'constructor') {
      for (const p of m.params) {
        if (p.decorators && p.decorators.length > 0) continue;
        if (!p.modifiers?.includes('private')) continue;
        const id = p.pattern.kind === 'Ident'
          ? p.pattern
          : p.pattern.kind === 'AssignPattern' && p.pattern.left.kind === 'Ident'
            ? p.pattern.left
            : undefined;
        if (!id || id.name.startsWith('_')) continue;
        register(`ts:${id.name}`, {
          name: id.name,
          isHash: false,
          kind: 'field',
          start: id.start,
          end: id.end,
          used: false,
        });
      }
    }
  }

  if (members.size === 0) return;

  // Scan the entire class body for reads/uses of `#private` and TS `private` members.
  let hasDynamicThisAccess = false;
  const visitClassNode = (node: Node, parent?: Node): void => {
    // Skip declaration name nodes themselves
    if (
      (parent?.kind === 'FieldDef' || parent?.kind === 'MethodDef')
      && parent.name === node
    ) {
      return;
    }

    if (node.kind === 'PrivateIdent') {
      const entry = members.get(node.name);
      if (entry) entry.used = true;
      return;
    }

    if (node.kind === 'Member') {
      if (node.computed && node.object.kind === 'This') {
        hasDynamicThisAccess = true;
      }
      if (!node.computed) {
        if (node.property.kind === 'PrivateIdent') {
          const entry = members.get(node.property.name);
          if (entry) entry.used = true;
        } else if (node.property.kind === 'Ident') {
          const entry = members.get(`ts:${node.property.name}`);
          if (entry) entry.used = true;
        }
      }
      visitClassNode(node.object, node);
      if (node.computed) visitClassNode(node.property, node);
      return;
    }

    // Object destructuring of `this` (`const { foo } = this;`)
    if (node.kind === 'VarDeclarator' && node.init?.kind === 'This' && node.id.kind === 'ObjectPattern') {
      for (const p of node.id.props) {
        if (!p.computed && p.key?.kind === 'Ident') {
          const entry = members.get(`ts:${p.key.name}`);
          if (entry) entry.used = true;
        }
      }
    }

    // Skip pure write-only `this.#field = expr`, `this.#field += expr`, `this.#field++` directly in ExprStmt for fields
    if (node.kind === 'ExprStmt') {
      if (
        node.expr.kind === 'Assign'
        && node.expr.left.kind === 'Member'
        && !node.expr.left.computed
        && node.expr.left.object.kind === 'This'
      ) {
        const prop = node.expr.left.property;
        const entry = prop.kind === 'PrivateIdent'
          ? members.get(prop.name)
          : prop.kind === 'Ident'
            ? members.get(`ts:${prop.name}`)
            : undefined;
        if (entry?.kind === 'field') {
          visitClassNode(node.expr.right, node.expr);
          return;
        }
      }
      if (
        node.expr.kind === 'Update'
        && node.expr.operand.kind === 'Member'
        && !node.expr.operand.computed
        && node.expr.operand.object.kind === 'This'
      ) {
        const prop = node.expr.operand.property;
        const entry = prop.kind === 'PrivateIdent'
          ? members.get(prop.name)
          : prop.kind === 'Ident'
            ? members.get(`ts:${prop.name}`)
            : undefined;
        if (entry?.kind === 'field') {
          return;
        }
      }
    }

    eachChild(node, (child) => visitClassNode(child, node));
  };

  for (const m of cls.members) {
    visitClassNode(m, cls);
  }

  for (const entry of members.values()) {
    if (entry.used) continue;
    if (!entry.isHash && hasDynamicThisAccess) continue;
    raw.push({
      code: 'unused-private-member',
      message: `Private ${entry.kind} '${entry.name}' is declared but never read`,
      severity: 'hint',
      tag: 'unnecessary',
      start: entry.start,
      end: entry.end,
    });
  }
}

export function check(doc: Doc, service: Service): Problem[] {
  if (doc.errors.length > 0 || doc.tooDeep || doc.info.isDts) return [];

  const raw: Problem[] = [];
  const hasIgnoreComment = doc.comments.some((c) => c.kind === 'line' && c.text.includes('openjs-ignore'));
  const lineStarts = hasIgnoreComment ? buildLineStarts(doc.src) : undefined;
  const ignored = lineStarts ? ignoredMap(doc, lineStarts) : undefined;

  // -------------------------------------------------------------------------
  // Pass 1: Scope- & role-aware dead/unused binding analysis (O(n))
  // -------------------------------------------------------------------------
  const allScopes: Scope[] = [];
  const moduleScope = createScope('module');
  allScopes.push(moduleScope);
  const importBindings: Binding[] = [];
  let hasJsx = false;

  const registerPatternBindings = (
    pat: Pattern,
    targetScope: Scope,
    opts: { exported: boolean; isUsing?: boolean; restSibling?: boolean },
  ): void => {
    switch (pat.kind) {
      case 'Ident':
        if (pat.name) {
          addBinding(targetScope, {
            name: pat.name,
            kind: 'variable',
            start: pat.start,
            end: pat.end,
            exported: opts.exported,
            reads: 0,
            restSibling: opts.restSibling,
            isUsing: opts.isUsing,
          });
        }
        return;
      case 'AssignPattern':
        registerPatternBindings(pat.left, targetScope, opts);
        return;
      case 'RestPattern':
        registerPatternBindings(pat.arg, targetScope, { exported: opts.exported, isUsing: opts.isUsing });
        return;
      case 'ArrayPattern':
        for (const item of pat.items) {
          if (item) registerPatternBindings(item, targetScope, { exported: opts.exported, isUsing: opts.isUsing });
        }
        return;
      case 'ObjectPattern': {
        const hasRest = pat.props.some((p) => p.rest);
        for (const prop of pat.props) {
          if (prop.rest) {
            registerPatternBindings(prop.value, targetScope, { exported: opts.exported, isUsing: opts.isUsing });
          } else {
            registerPatternBindings(prop.value, targetScope, {
              exported: opts.exported,
              isUsing: opts.isUsing,
              restSibling: hasRest || opts.restSibling,
            });
          }
        }
        return;
      }
      case 'Member':
        return;
    }
  };

  /** Registers declarations belonging to a statement list before walking expressions (handles hoisting). */
  const hoistStmtList = (stmts: readonly Stmt[], scope: Scope): void => {
    const hoistDecl = (stmt: Stmt, exported: boolean): void => {
      switch (stmt.kind) {
        case 'ImportDecl':
          for (const spec of stmt.specifiers) {
            if (!spec.local.name) continue;
            const b: Binding = {
              name: spec.local.name,
              kind: 'import',
              start: spec.local.start,
              end: spec.local.end,
              exported: false,
              reads: 0,
            };
            addBinding(moduleScope, b);
            importBindings.push(b);
          }
          return;
        case 'VarDecl': {
          if (stmt.declare) return;
          const target = stmt.declKind === 'var' ? scope.hoistTarget : scope;
          const isUsing = stmt.declKind === 'using' || stmt.declKind === 'await using';
          for (const d of stmt.decls) {
            registerPatternBindings(d.id, target, { exported, isUsing });
          }
          return;
        }
        case 'FunctionDecl':
          if (!stmt.declare && stmt.name?.name) {
            addBinding(scope.hoistTarget, {
              name: stmt.name.name,
              kind: 'function',
              start: stmt.name.start,
              end: stmt.name.end,
              exported,
              reads: 0,
              selfSpan: { start: stmt.start, end: stmt.end },
            });
          }
          return;
        case 'ClassDecl':
          if (!stmt.declare && stmt.name?.name) {
            addBinding(scope, {
              name: stmt.name.name,
              kind: 'class',
              start: stmt.name.start,
              end: stmt.name.end,
              exported,
              reads: 0,
              selfSpan: { start: stmt.start, end: stmt.end },
            });
          }
          return;
        case 'InterfaceDecl':
          if (!stmt.declare && stmt.name.name) {
            addBinding(scope, {
              name: stmt.name.name,
              kind: 'interface',
              start: stmt.name.start,
              end: stmt.name.end,
              exported,
              reads: 0,
              selfSpan: { start: stmt.start, end: stmt.end },
            });
          }
          return;
        case 'TypeAliasDecl':
          if (!stmt.declare && stmt.name.name) {
            addBinding(scope, {
              name: stmt.name.name,
              kind: 'type',
              start: stmt.name.start,
              end: stmt.name.end,
              exported,
              reads: 0,
              selfSpan: { start: stmt.start, end: stmt.end },
            });
          }
          return;
        case 'EnumDecl':
          if (!stmt.declare && stmt.name.name) {
            addBinding(scope, {
              name: stmt.name.name,
              kind: 'enum',
              start: stmt.name.start,
              end: stmt.name.end,
              exported,
              reads: 0,
              selfSpan: { start: stmt.start, end: stmt.end },
            });
          }
          return;
        case 'NamespaceDecl':
          if (!stmt.declare && stmt.name.kind === 'Ident' && stmt.name.name && stmt.name.name !== 'global') {
            addBinding(scope, {
              name: stmt.name.name,
              kind: 'namespace',
              start: stmt.name.start,
              end: stmt.name.end,
              exported,
              reads: 0,
              selfSpan: { start: stmt.start, end: stmt.end },
            });
          }
          return;
        case 'ExportDecl':
          if (stmt.exportKind === 'decl' && stmt.decl && stmt.decl.kind !== 'Ident') {
            hoistDecl(stmt.decl as Stmt, true);
          } else if (
            stmt.exportKind === 'default'
            && stmt.decl
            && (stmt.decl.kind === 'FunctionDecl' || stmt.decl.kind === 'ClassDecl')
          ) {
            hoistDecl(stmt.decl, true);
          }
          return;
        default:
          return;
      }
    };

    for (const stmt of stmts) hoistDecl(stmt, false);
  };

  /** Visits expressions inside binding patterns (computed keys & default values) without counting the bound identifier as a read. */
  const visitPatternExtras = (pat: Pattern, scope: Scope): void => {
    switch (pat.kind) {
      case 'Ident':
        return;
      case 'AssignPattern':
        visitPatternExtras(pat.left, scope);
        visitNode(pat.right, scope);
        return;
      case 'RestPattern':
        visitPatternExtras(pat.arg, scope);
        return;
      case 'ArrayPattern':
        for (const item of pat.items) if (item) visitPatternExtras(item, scope);
        return;
      case 'ObjectPattern':
        for (const prop of pat.props) {
          if (prop.computed && prop.key) visitNode(prop.key, scope);
          visitPatternExtras(prop.value, scope);
        }
        return;
      case 'Member':
        visitNode(pat.object, scope);
        if (pat.computed) visitNode(pat.property, scope);
        return;
    }
  };

  // Registers parameter names into a scope as pre-read so shadowing hides outer bindings without noisy unused-param hints.
  const registerParamPattern = (pat: Pattern, targetScope: Scope): void => {
    switch (pat.kind) {
      case 'Ident':
        if (pat.name) {
          addBinding(targetScope, {
            name: pat.name,
            kind: 'variable',
            start: pat.start,
            end: pat.end,
            exported: true,
            reads: 1,
          });
        }
        return;
      case 'AssignPattern':
        registerParamPattern(pat.left, targetScope);
        return;
      case 'RestPattern':
        registerParamPattern(pat.arg, targetScope);
        return;
      case 'ArrayPattern':
        for (const item of pat.items) if (item) registerParamPattern(item, targetScope);
        return;
      case 'ObjectPattern':
        for (const p of pat.props) registerParamPattern(p.value, targetScope);
        return;
      default:
        return;
    }
  };

  // Registers generic type parameters into a scope as pre-read so `<T>` shadows outer imports/types of the same name.
  const registerTypeParams = (typeParams: readonly TypeParam[] | undefined, targetScope: Scope): void => {
    if (!typeParams) return;
    for (const tp of typeParams) {
      if (tp.name.name) {
        addBinding(targetScope, {
          name: tp.name.name,
          kind: 'type',
          start: tp.name.start,
          end: tp.name.end,
          exported: true,
          reads: 1,
        });
      }
    }
  };

  const visitFunctionLike = (
    fn: FunctionDecl | FunctionExpr | ArrowFunction | MethodDef,
    parentScope: Scope,
  ): void => {
    const fnScope = createScope('function', parentScope);
    allScopes.push(fnScope);

    if ('typeParams' in fn && fn.typeParams) {
      registerTypeParams(fn.typeParams, fnScope);
      for (const tp of fn.typeParams) {
        if (tp.constraint) visitNode(tp.constraint, fnScope);
        if (tp.default) visitNode(tp.default, fnScope);
      }
    }
    for (const p of fn.params) {
      if (p.decorators) for (const d of p.decorators) visitNode(d, parentScope);
      registerParamPattern(p.pattern, fnScope);
      visitPatternExtras(p.pattern, fnScope);
      if (p.type) visitNode(p.type, fnScope);
      if (p.default) visitNode(p.default, fnScope);
    }
    if (fn.returnType) visitNode(fn.returnType, fnScope);
    if (fn.body) {
      if (fn.body.kind === 'Block') {
        hoistStmtList(fn.body.body, fnScope);
        for (const s of fn.body.body) visitNode(s, fnScope);
      } else {
        visitNode(fn.body, fnScope);
      }
    }
  };

  const visitClassLike = (cls: ClassDecl | ClassExpr, parentScope: Scope): void => {
    if (cls.decorators) for (const d of cls.decorators) visitNode(d, parentScope);
    let classScope = parentScope;
    if (cls.typeParams && cls.typeParams.length > 0) {
      classScope = createScope('block', parentScope);
      allScopes.push(classScope);
      registerTypeParams(cls.typeParams, classScope);
      for (const tp of cls.typeParams) {
        if (tp.constraint) visitNode(tp.constraint, classScope);
        if (tp.default) visitNode(tp.default, classScope);
      }
    }
    if (cls.superClass) visitNode(cls.superClass, classScope);
    if (cls.superTypeArgs) for (const ta of cls.superTypeArgs) visitNode(ta, classScope);
    if (cls.implements) for (const im of cls.implements) visitNode(im, classScope);
    for (const m of cls.members) {
      if (m.kind === 'StaticBlock') {
        const blockScope = createScope('block', classScope);
        allScopes.push(blockScope);
        hoistStmtList(m.body, blockScope);
        for (const s of m.body) visitNode(s, blockScope);
      } else if (m.kind === 'IndexSignature') {
        visitNode(m.type, classScope);
      } else if (m.kind === 'FieldDef') {
        if (m.decorators) for (const d of m.decorators) visitNode(d, classScope);
        if (m.computed) visitNode(m.name, classScope);
        if (m.type) visitNode(m.type, classScope);
        if (m.init) visitNode(m.init, classScope);
      } else if (m.kind === 'MethodDef') {
        if (m.decorators) for (const d of m.decorators) visitNode(d, classScope);
        if (m.computed) visitNode(m.name, classScope);
        visitFunctionLike(m, classScope);
      }
    }
    checkUnusedPrivateMembers(cls, raw);
  };

  const visitNode = (node: Node, scope: Scope): void => {
    switch (node.kind) {
      case 'Ident':
        if (node.name) recordRead(scope, node.name, node.start);
        return;

      case 'PrivateIdent':
      case 'This':
      case 'Super':
      case 'Missing':
      case 'Empty':
      case 'Debugger':
      case 'Break':
      case 'Continue':
      case 'ImportDecl':
        return;

      case 'Literal':
        if (node.parts) for (const p of node.parts) visitNode(p, scope);
        return;

      case 'TypeNode':
        for (const n of node.names) {
          if (n.name) recordRead(scope, n.name, n.start);
        }
        if (node.members) {
          for (const m of node.members) {
            if (m.params) {
              for (const p of m.params) if (p.type) visitNode(p.type, scope);
            }
            if (m.type) visitNode(m.type, scope);
            if (m.returnType) visitNode(m.returnType, scope);
          }
        }
        return;

      case 'Member':
        visitNode(node.object, scope);
        if (node.computed) visitNode(node.property, scope);
        return;

      case 'Prop':
        if (node.propKind === 'spread') {
          if (node.value) visitNode(node.value, scope);
          return;
        }
        if (node.shorthand) {
          if (node.key) visitNode(node.key, scope);
          return;
        }
        if (node.computed && node.key) visitNode(node.key, scope);
        if (node.params || node.body) {
          // Object method / getter / setter
          const mScope = createScope('function', scope);
          allScopes.push(mScope);
          for (const p of node.params ?? []) {
            registerParamPattern(p.pattern, mScope);
            visitPatternExtras(p.pattern, mScope);
            if (p.type) visitNode(p.type, mScope);
            if (p.default) visitNode(p.default, mScope);
          }
          if (node.returnType) visitNode(node.returnType, mScope);
          if (node.body) {
            hoistStmtList(node.body.body, mScope);
            for (const s of node.body.body) visitNode(s, mScope);
          }
        } else if (node.value) {
          visitNode(node.value, scope);
        }
        return;

      case 'JsxElement':
        hasJsx = true;
        // Only component tags (uppercase or member expression like `UI.Button`) reference JS bindings.
        if (node.tag.kind !== 'Ident' || /^[A-Z_$]/.test(node.tag.name)) {
          visitNode(node.tag, scope);
        }
        for (const a of node.attrs) {
          if (a.value) visitNode(a.value, scope);
        }
        for (const c of node.children) visitNode(c, scope);
        return;

      case 'JsxFragment':
        hasJsx = true;
        for (const c of node.children) visitNode(c, scope);
        return;

      case 'Call':
        if (node.callee.kind === 'Ident' && node.callee.name === 'eval') {
          markScopeChainUsed(scope);
        }
        visitNode(node.callee, scope);
        if (node.typeArgs) for (const ta of node.typeArgs) visitNode(ta, scope);
        for (const a of node.args) visitNode(a, scope);
        return;

      case 'ExprStmt':
        // Pure write statements (`x = 1;`, `x += 1;`, `x++;`) whose result is discarded do NOT read `x`.
        if (node.expr.kind === 'Assign' && node.expr.left.kind === 'Ident') {
          visitNode(node.expr.right, scope);
          return;
        }
        if (node.expr.kind === 'Update' && node.expr.operand.kind === 'Ident') {
          return;
        }
        visitNode(node.expr, scope);
        return;

      case 'Assign':
        if (node.op === '=' && node.left.kind === 'Ident') {
          // Simple assignment expression `a = (b = 1)` writes `b` without reading `b`.
          visitNode(node.right, scope);
          return;
        }
        if (node.op === '=' && (node.left.kind === 'ArrayPattern' || node.left.kind === 'ObjectPattern')) {
          visitPatternExtras(node.left, scope);
          visitNode(node.right, scope);
          return;
        }
        visitNode(node.left, scope);
        visitNode(node.right, scope);
        return;

      case 'VarDecl':
        if (node.declare) return;
        for (const d of node.decls) {
          visitPatternExtras(d.id, scope);
          if (d.type) visitNode(d.type, scope);
          if (d.init) visitNode(d.init, scope);
        }
        return;

      case 'FunctionDecl':
        if (!node.declare) visitFunctionLike(node, scope);
        return;

      case 'FunctionExpr': {
        const exprScope = node.name?.name ? createScope('function', scope) : scope;
        if (exprScope !== scope) {
          allScopes.push(exprScope);
          addBinding(exprScope, {
            name: node.name!.name,
            kind: 'function',
            start: node.name!.start,
            end: node.name!.end,
            exported: true,
            reads: 1,
          });
        }
        visitFunctionLike(node, exprScope);
        return;
      }

      case 'ArrowFunction':
        visitFunctionLike(node, scope);
        return;

      case 'ClassDecl':
        if (!node.declare) visitClassLike(node, scope);
        return;

      case 'ClassExpr':
        visitClassLike(node, scope);
        return;

      case 'InterfaceDecl': {
        if (node.declare) return;
        let ifaceScope = scope;
        if (node.typeParams && node.typeParams.length > 0) {
          ifaceScope = createScope('block', scope);
          allScopes.push(ifaceScope);
          registerTypeParams(node.typeParams, ifaceScope);
          for (const tp of node.typeParams) {
            if (tp.constraint) visitNode(tp.constraint, ifaceScope);
            if (tp.default) visitNode(tp.default, ifaceScope);
          }
        }
        for (const ext of node.extends) visitNode(ext, ifaceScope);
        for (const m of node.members) {
          if (m.params) for (const p of m.params) if (p.type) visitNode(p.type, ifaceScope);
          if (m.type) visitNode(m.type, ifaceScope);
          if (m.returnType) visitNode(m.returnType, ifaceScope);
        }
        return;
      }

      case 'TypeAliasDecl': {
        if (node.declare) return;
        let aliasScope = scope;
        if (node.typeParams && node.typeParams.length > 0) {
          aliasScope = createScope('block', scope);
          allScopes.push(aliasScope);
          registerTypeParams(node.typeParams, aliasScope);
          for (const tp of node.typeParams) {
            if (tp.constraint) visitNode(tp.constraint, aliasScope);
            if (tp.default) visitNode(tp.default, aliasScope);
          }
        }
        visitNode(node.type, aliasScope);
        return;
      }

      case 'EnumDecl':
        if (node.declare) return;
        for (const m of node.members) {
          if (m.init) visitNode(m.init, scope);
        }
        return;

      case 'NamespaceDecl':
        if (node.declare || !node.body) return;
        {
          const nsScope = createScope('block', scope);
          allScopes.push(nsScope);
          hoistStmtList(node.body, nsScope);
          for (const s of node.body) visitNode(s, nsScope);
        }
        return;

      case 'ExportDecl':
        if (node.exportKind === 'named' && !node.source && node.specifiers) {
          for (const spec of node.specifiers) {
            if (spec.local.name) {
              recordRead(scope, spec.local.name, spec.local.start);
              const list = moduleScope.bindings.get(spec.local.name);
              if (list) for (const b of list) b.exported = true;
            }
          }
          return;
        }
        if (node.exportKind === 'default' && node.decl) {
          visitNode(node.decl, scope);
          return;
        }
        if (node.exportKind === 'decl' && node.decl) {
          visitNode(node.decl, scope);
          return;
        }
        if (node.exportKind === 'assign' && node.decl) {
          visitNode(node.decl, scope);
          return;
        }
        return;

      case 'Block': {
        const blockScope = createScope('block', scope);
        allScopes.push(blockScope);
        hoistStmtList(node.body, blockScope);
        for (const s of node.body) visitNode(s, blockScope);
        return;
      }

      case 'For': {
        const forScope = createScope('block', scope);
        allScopes.push(forScope);
        if (node.init) {
          if (node.init.kind === 'VarDecl') hoistStmtList([node.init], forScope);
          visitNode(node.init, forScope);
        }
        if (node.test) visitNode(node.test, forScope);
        if (node.update) {
          // `for (let i = 0; i < 10; i++)`: simple update shouldn't count as sole read if `test` & `body` never read `i`
          if (node.update.kind === 'Update' && node.update.operand.kind === 'Ident') {
            // write-only update
          } else if (node.update.kind === 'Assign' && node.update.left.kind === 'Ident') {
            visitNode(node.update.right, forScope);
          } else {
            visitNode(node.update, forScope);
          }
        }
        visitNode(node.body, forScope);
        return;
      }

      case 'ForIn':
      case 'ForOf': {
        const loopScope = createScope('block', scope);
        allScopes.push(loopScope);
        visitNode(node.right, scope);
        if (node.left.kind === 'VarDecl') {
          hoistStmtList([node.left], loopScope);
          visitNode(node.left, loopScope);
        } else {
          visitPatternExtras(node.left, loopScope);
        }
        visitNode(node.body, loopScope);
        return;
      }

      case 'Catch': {
        const catchScope = createScope('block', scope);
        allScopes.push(catchScope);
        if (node.param) {
          // Catch parameter is intentionally not flagged if unused (classic JS idiom `catch (e) {}`).
          registerParamPattern(node.param, catchScope);
          visitPatternExtras(node.param, catchScope);
        }
        if (node.paramType) visitNode(node.paramType, catchScope);
        hoistStmtList(node.body.body, catchScope);
        for (const s of node.body.body) visitNode(s, catchScope);
        return;
      }

      case 'Switch': {
        visitNode(node.discriminant, scope);
        const switchScope = createScope('block', scope);
        allScopes.push(switchScope);
        for (const c of node.cases) hoistStmtList(c.consequent, switchScope);
        for (const c of node.cases) {
          if (c.test) visitNode(c.test, switchScope);
          for (const s of c.consequent) visitNode(s, switchScope);
        }
        return;
      }

      case 'With':
        visitNode(node.object, scope);
        markScopeChainUsed(scope);
        visitNode(node.body, scope);
        return;

      default:
        eachChild(node, (child) => visitNode(child, scope));
        return;
    }
  };

  // Run scope-aware pass over the module program
  hoistStmtList(doc.program.body, moduleScope);
  for (const stmt of doc.program.body) visitNode(stmt, moduleScope);

  // JSDoc type references keep JSDoc-only imports & type declarations alive
  const jsDocNames = collectJsDocReferencedNames(doc);
  for (const name of jsDocNames) {
    const list = moduleScope.bindings.get(name);
    if (list) for (const b of list) b.reads++;
  }

  // Classic JSX transform compatibility: `import React from 'react'` when file uses JSX
  if (hasJsx) {
    const reactList = moduleScope.bindings.get('React');
    if (reactList) for (const b of reactList) if (b.kind === 'import') b.reads++;
  }

  // Emit unused-import, unused-variable, and unused-declaration diagnostics
  for (const b of importBindings) {
    if (b.name.startsWith('_') || moduleScope.hasDynamicLookup) continue;
    if (b.reads === 0) {
      raw.push({
        code: 'unused-import',
        message: `'${b.name}' is imported but never used`,
        severity: 'hint',
        tag: 'unnecessary',
        start: b.start,
        end: b.end,
      });
    }
  }

  const hasModuleSyntax = doc.info.imports.length > 0
    || doc.info.exports.length > 0
    || (doc.info.moduleRefs?.length ?? 0) > 0
    || doc.src.includes('module.exports')
    || doc.src.includes('exports.');

  const isModuleFile = doc.isTs
    || /\.[cm]js$/i.test(doc.info.relPath || doc.uri)
    || hasModuleSyntax;

  for (const scope of allScopes) {
    if (scope.hasDynamicLookup) continue;
    for (const list of scope.bindings.values()) {
      // Declaration merging: if any merged sibling (`interface Foo` + `export class Foo`) is exported, keep all siblings live.
      if (list.length > 1 && list.some((b) => b.exported)) continue;
      for (const b of list) {
        if (b.kind === 'import' || b.exported || b.reads > 0 || b.name.startsWith('_') || b.restSibling || b.isUsing) {
          continue;
        }
        // In classic non-module `.js` scripts (e.g. `<script>` globals), skip top-level unused declarations.
        if (scope === moduleScope && !isModuleFile && b.kind !== 'variable') {
          continue;
        }
        // In script-mode `.ts` files (no import/export), top-level interfaces matching a global interface augment it.
        if (
          scope === moduleScope
          && !hasModuleSyntax
          && b.kind === 'interface'
          && (
            GLOBAL_AUGMENT_INTERFACES.has(b.name)
            || service.index.globalCandidates(b.name[0]?.toLowerCase()).some((s) => s.name === b.name)
          )
        ) {
          continue;
        }
        if (b.kind === 'variable') {
          raw.push({
            code: 'unused-variable',
            message: `'${b.name}' is declared but its value is never read`,
            severity: 'hint',
            tag: 'unnecessary',
            start: b.start,
            end: b.end,
          });
        } else {
          const kindLabel = b.kind === 'type' ? 'Type alias' : b.kind[0].toUpperCase() + b.kind.slice(1);
          raw.push({
            code: 'unused-declaration',
            message: `${kindLabel} '${b.name}' is declared but never used`,
            severity: 'hint',
            tag: 'unnecessary',
            start: b.start,
            end: b.end,
          });
        }
      }
    }
  }

  // -------------------------------------------------------------------------
  // Pass 2: Unreachable code, duplicate keys/cases, self-compare, arity, deprecated
  // -------------------------------------------------------------------------
  const checkStmtList = (stmts: readonly Stmt[]): void => {
    let terminated = false;
    let firstDead: Stmt | undefined;
    let lastDead: Stmt | undefined;

    for (const stmt of stmts) {
      if (terminated) {
        // Hoisted function/type/interface declarations and empty `;` are not unreachable code.
        if (
          stmt.kind !== 'FunctionDecl'
          && stmt.kind !== 'TypeAliasDecl'
          && stmt.kind !== 'InterfaceDecl'
          && stmt.kind !== 'Empty'
        ) {
          if (!firstDead) firstDead = stmt;
          lastDead = stmt;
        }
        continue;
      }
      if (alwaysTerminates(stmt)) {
        terminated = true;
      }
    }
    if (firstDead && lastDead) {
      raw.push({
        code: 'unreachable',
        message: 'Unreachable code detected',
        severity: 'hint',
        tag: 'unnecessary',
        start: firstDead.start,
        end: lastDead.end,
      });
    }
  };

  walkWithPath(doc.program, (node, path) => {
    if (node.kind === 'Block' || node.kind === 'Program') {
      checkStmtList(node.body);
    } else if (node.kind === 'SwitchCase') {
      checkStmtList(node.consequent);
    } else if (node.kind === 'If' && node.test.kind === 'Literal' && node.test.type === 'boolean') {
      if (node.test.raw === 'false') {
        if (node.consequent.kind !== 'Empty' && !(node.consequent.kind === 'Block' && node.consequent.body.length === 0)) {
          raw.push({
            code: 'unreachable',
            message: 'Unreachable code detected',
            severity: 'hint',
            tag: 'unnecessary',
            start: node.consequent.start,
            end: node.consequent.end,
          });
        }
      } else if (node.test.raw === 'true' && node.alternate) {
        if (node.alternate.kind !== 'Empty' && !(node.alternate.kind === 'Block' && node.alternate.body.length === 0)) {
          raw.push({
            code: 'unreachable',
            message: 'Unreachable code detected',
            severity: 'hint',
            tag: 'unnecessary',
            start: node.alternate.start,
            end: node.alternate.end,
          });
        }
      }
    } else if (node.kind === 'While' && node.test.kind === 'Literal' && node.test.type === 'boolean' && node.test.raw === 'false') {
      if (node.body.kind !== 'Empty' && !(node.body.kind === 'Block' && node.body.body.length === 0)) {
        raw.push({
          code: 'unreachable',
          message: 'Unreachable code detected',
          severity: 'hint',
          tag: 'unnecessary',
          start: node.body.start,
          end: node.body.end,
        });
      }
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

    // Duplicate object literal keys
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

    // Self-comparison (`x === x`, `x !== x`)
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

    // Call argument count checks (only for direct non-spread calls to known functions)
    if (node.kind === 'Call' && node.callee.kind === 'Ident' && !node.args.some((a) => a.kind === 'Spread')) {
      const syms = service.resolveName(doc, node.callee.name);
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

    // Deprecated symbol usage (O(1) pre-filtered via `index.hasDeprecatedName`)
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

/** True when an expression is guaranteed side-effect-free (safe to auto-delete with its variable). */
export function isPureExpr(expr: Expr | undefined): boolean {
  if (!expr) return true;
  switch (expr.kind) {
    case 'Literal':
      return !expr.parts || expr.parts.every(isPureExpr);
    case 'Ident':
    case 'This':
    case 'ArrowFunction':
    case 'FunctionExpr':
    case 'ClassExpr':
      return true;
    case 'Array':
      return expr.items.every((i) => !i || isPureExpr(i));
    case 'Object':
      return expr.props.every((p) => (!p.computed || isPureExpr(p.key)) && isPureExpr(p.value));
    case 'Unary':
      return expr.op !== 'delete' && isPureExpr(expr.operand);
    case 'Binary':
    case 'Logical':
      return isPureExpr(expr.left) && isPureExpr(expr.right);
    case 'Conditional':
      return isPureExpr(expr.test) && isPureExpr(expr.consequent) && isPureExpr(expr.alternate);
    case 'AsExpr':
    case 'SatisfiesExpr':
    case 'NonNull':
    case 'TypeAssertion':
      return isPureExpr(expr.expr);
    default:
      return false;
  }
}
