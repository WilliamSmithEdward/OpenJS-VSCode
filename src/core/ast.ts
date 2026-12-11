/**
 * JavaScript & TypeScript (ES2025 + TS + JSX/TSX) syntax tree and generic
 * zero-allocation walkers. Every node carries character offsets `[start, end)`.
 */

export interface Span {
  start: number;
  end: number;
}

interface Base<K extends string> {
  kind: K;
  start: number;
  end: number;
  /** True when the expression was enclosed in parentheses. */
  paren?: boolean;
  /** Leading JSDoc/TSDoc comment text, when present. */
  doc?: string;
}

export interface Ident extends Base<'Ident'> {
  name: string;
}

export interface PrivateIdent extends Base<'PrivateIdent'> {
  name: string;
}

export interface Literal extends Base<'Literal'> {
  type: 'number' | 'bigint' | 'string' | 'template' | 'boolean' | 'null' | 'regex';
  raw: string;
  /** Embedded `${...}` expressions inside a template literal. */
  parts?: Expr[];
}

export interface ThisExpr extends Base<'This'> {}
export interface SuperExpr extends Base<'Super'> {}
export interface Missing extends Base<'Missing'> {}

export interface TypeParam extends Base<'TypeParam'> {
  name: Ident;
  constraint?: TypeNode;
  default?: TypeNode;
}

export interface TypeMember extends Base<'TypeMember'> {
  memberKind: 'property' | 'method' | 'call' | 'construct' | 'index';
  name?: Ident;
  optional?: boolean;
  readonly?: boolean;
  params?: Param[];
  type?: TypeNode;
  returnType?: TypeNode;
}

/**
 * Lightweight TypeScript type representation: keeps raw `text` for fast display
 * and `names` for cross-file reference/rename/definition resolution, plus
 * optional `members` for inline object type literals `{ a: string }`.
 */
export interface TypeNode extends Base<'TypeNode'> {
  text: string;
  names: Ident[];
  members?: TypeMember[];
}

export interface Param extends Base<'Param'> {
  pattern: Pattern;
  type?: TypeNode;
  default?: Expr;
  rest?: boolean;
  optional?: boolean;
  /** Parameter property modifiers (`public`, `private`, `protected`, `readonly`). */
  modifiers?: string[];
  decorators?: Decorator[];
}

export interface Decorator extends Base<'Decorator'> {
  expr: Expr;
}

export interface ArrayExpr extends Base<'Array'> {
  items: (Expr | null)[];
}

export interface Prop extends Base<'Prop'> {
  propKind: 'init' | 'get' | 'set' | 'method' | 'spread';
  key?: Expr;
  value?: Expr;
  computed?: boolean;
  shorthand?: boolean;
  async?: boolean;
  generator?: boolean;
  params?: Param[];
  returnType?: TypeNode;
  body?: Block;
}

export interface ObjectExpr extends Base<'Object'> {
  props: Prop[];
}

export interface FunctionExpr extends Base<'FunctionExpr'> {
  name?: Ident;
  async?: boolean;
  generator?: boolean;
  typeParams?: TypeParam[];
  params: Param[];
  returnType?: TypeNode;
  body: Block;
}

export interface ArrowFunction extends Base<'ArrowFunction'> {
  async?: boolean;
  typeParams?: TypeParam[];
  params: Param[];
  returnType?: TypeNode;
  body: Block | Expr;
}

export interface ClassExpr extends Base<'ClassExpr'> {
  name?: Ident;
  typeParams?: TypeParam[];
  superClass?: Expr;
  superTypeArgs?: TypeNode[];
  implements?: TypeNode[];
  members: ClassMember[];
  decorators?: Decorator[];
}

export interface CallExpr extends Base<'Call'> {
  callee: Expr;
  typeArgs?: TypeNode[];
  args: Expr[];
  argsStart: number;
  optional?: boolean;
}

export interface NewExpr extends Base<'New'> {
  callee: Expr;
  typeArgs?: TypeNode[];
  args: Expr[];
  argsStart?: number;
}

export interface MemberExpr extends Base<'Member'> {
  object: Expr;
  property: Expr;
  computed: boolean;
  optional?: boolean;
  /** Offset right after `.` or `?.`, where member completion triggers. */
  dotEnd: number;
}

export interface UnaryExpr extends Base<'Unary'> {
  op: string;
  operand: Expr;
}

export interface UpdateExpr extends Base<'Update'> {
  op: '++' | '--';
  prefix: boolean;
  operand: Expr;
}

export interface BinaryExpr extends Base<'Binary'> {
  op: string;
  left: Expr;
  right: Expr;
}

export interface LogicalExpr extends Base<'Logical'> {
  op: '&&' | '||' | '??';
  left: Expr;
  right: Expr;
}

export interface AssignExpr extends Base<'Assign'> {
  op: string;
  left: Expr | Pattern;
  right: Expr;
}

export interface ConditionalExpr extends Base<'Conditional'> {
  test: Expr;
  consequent: Expr;
  alternate: Expr;
}

export interface SequenceExpr extends Base<'Sequence'> {
  exprs: Expr[];
}

export interface AwaitExpr extends Base<'Await'> {
  arg: Expr;
}

export interface YieldExpr extends Base<'Yield'> {
  arg?: Expr;
  delegate?: boolean;
}

export interface SpreadExpr extends Base<'Spread'> {
  arg: Expr;
}

export interface TaggedTemplateExpr extends Base<'TaggedTemplate'> {
  tag: Expr;
  quasi: Literal;
}

export interface AsExpr extends Base<'AsExpr'> {
  expr: Expr;
  type: TypeNode;
}

export interface SatisfiesExpr extends Base<'SatisfiesExpr'> {
  expr: Expr;
  type: TypeNode;
}

export interface NonNullExpr extends Base<'NonNull'> {
  expr: Expr;
}

export interface TypeAssertion extends Base<'TypeAssertion'> {
  type: TypeNode;
  expr: Expr;
}

export interface JsxAttr extends Base<'JsxAttr'> {
  name?: Ident;
  value?: Expr;
  spread?: boolean;
}

export interface JsxElement extends Base<'JsxElement'> {
  tag: Expr;
  attrs: JsxAttr[];
  children: Expr[];
  selfClosing: boolean;
}

export interface JsxFragment extends Base<'JsxFragment'> {
  children: Expr[];
}

// Patterns
export interface ArrayPattern extends Base<'ArrayPattern'> {
  items: (Pattern | null)[];
}

export interface ObjectPatternProp extends Base<'ObjectPatternProp'> {
  key?: Expr;
  value: Pattern;
  shorthand?: boolean;
  rest?: boolean;
  computed?: boolean;
}

export interface ObjectPattern extends Base<'ObjectPattern'> {
  props: ObjectPatternProp[];
}

export interface RestPattern extends Base<'RestPattern'> {
  arg: Pattern;
}

export interface AssignPattern extends Base<'AssignPattern'> {
  left: Pattern;
  right: Expr;
}

export type Pattern = Ident | ArrayPattern | ObjectPattern | RestPattern | AssignPattern | MemberExpr;

// Class members
export interface MethodDef extends Base<'MethodDef'> {
  name: Expr;
  computed?: boolean;
  methodKind: 'constructor' | 'method' | 'get' | 'set';
  modifiers: string[];
  async?: boolean;
  generator?: boolean;
  optional?: boolean;
  typeParams?: TypeParam[];
  params: Param[];
  returnType?: TypeNode;
  body?: Block;
  decorators?: Decorator[];
}

export interface FieldDef extends Base<'FieldDef'> {
  name: Expr;
  computed?: boolean;
  modifiers: string[];
  optional?: boolean;
  definite?: boolean;
  type?: TypeNode;
  init?: Expr;
  decorators?: Decorator[];
}

export interface StaticBlock extends Base<'StaticBlock'> {
  body: Stmt[];
}

export interface IndexSignature extends Base<'IndexSignature'> {
  modifiers: string[];
  param: Param;
  type: TypeNode;
}

export type ClassMember = MethodDef | FieldDef | StaticBlock | IndexSignature;

// Statements & Declarations
export interface Block extends Base<'Block'> {
  body: Stmt[];
}

export interface EmptyStmt extends Base<'Empty'> {}

export interface ExprStmt extends Base<'ExprStmt'> {
  expr: Expr;
}

export interface VarDeclarator extends Base<'VarDeclarator'> {
  id: Pattern;
  type?: TypeNode;
  definite?: boolean;
  init?: Expr;
}

export interface VarDecl extends Base<'VarDecl'> {
  declKind: 'var' | 'let' | 'const' | 'using' | 'await using';
  decls: VarDeclarator[];
  declare?: boolean;
}

export interface FunctionDecl extends Base<'FunctionDecl'> {
  name?: Ident;
  async?: boolean;
  generator?: boolean;
  declare?: boolean;
  typeParams?: TypeParam[];
  params: Param[];
  returnType?: TypeNode;
  body?: Block;
}

export interface ClassDecl extends Base<'ClassDecl'> {
  name?: Ident;
  'abstract'?: boolean;
  declare?: boolean;
  typeParams?: TypeParam[];
  superClass?: Expr;
  superTypeArgs?: TypeNode[];
  implements?: TypeNode[];
  members: ClassMember[];
  decorators?: Decorator[];
}

export interface InterfaceDecl extends Base<'InterfaceDecl'> {
  name: Ident;
  declare?: boolean;
  typeParams?: TypeParam[];
  extends: TypeNode[];
  members: TypeMember[];
}

export interface TypeAliasDecl extends Base<'TypeAliasDecl'> {
  name: Ident;
  declare?: boolean;
  typeParams?: TypeParam[];
  type: TypeNode;
}

export interface EnumMember extends Base<'EnumMember'> {
  name: Ident | Literal;
  init?: Expr;
}

export interface EnumDecl extends Base<'EnumDecl'> {
  name: Ident;
  const?: boolean;
  declare?: boolean;
  members: EnumMember[];
}

export interface NamespaceDecl extends Base<'NamespaceDecl'> {
  name: Ident | Literal;
  declare?: boolean;
  body?: Stmt[];
}

export interface ImportSpecifier extends Base<'ImportSpecifier'> {
  specKind: 'default' | 'namespace' | 'named';
  imported?: Ident;
  local: Ident;
  isType?: boolean;
}

export interface ImportDecl extends Base<'ImportDecl'> {
  isType?: boolean;
  specifiers: ImportSpecifier[];
  source: Literal;
}

export interface ExportSpecifier extends Base<'ExportSpecifier'> {
  local: Ident;
  exported: Ident;
  isType?: boolean;
}

export interface ExportDecl extends Base<'ExportDecl'> {
  exportKind: 'named' | 'default' | 'all' | 'decl' | 'assign';
  isType?: boolean;
  decl?: Stmt | Expr;
  specifiers?: ExportSpecifier[];
  namespaceAlias?: Ident;
  source?: Literal;
}

export interface IfStmt extends Base<'If'> {
  test: Expr;
  consequent: Stmt;
  alternate?: Stmt;
}

export interface SwitchCase extends Base<'SwitchCase'> {
  test?: Expr;
  consequent: Stmt[];
}

export interface SwitchStmt extends Base<'Switch'> {
  discriminant: Expr;
  cases: SwitchCase[];
}

export interface ForStmt extends Base<'For'> {
  init?: VarDecl | Expr;
  test?: Expr;
  update?: Expr;
  body: Stmt;
}

export interface ForInStmt extends Base<'ForIn'> {
  left: VarDecl | Pattern;
  right: Expr;
  body: Stmt;
}

export interface ForOfStmt extends Base<'ForOf'> {
  await?: boolean;
  left: VarDecl | Pattern;
  right: Expr;
  body: Stmt;
}

export interface WhileStmt extends Base<'While'> {
  test: Expr;
  body: Stmt;
}

export interface DoWhileStmt extends Base<'DoWhile'> {
  body: Stmt;
  test: Expr;
}

export interface CatchClause extends Base<'Catch'> {
  param?: Pattern;
  paramType?: TypeNode;
  body: Block;
}

export interface TryStmt extends Base<'Try'> {
  block: Block;
  handler?: CatchClause;
  finalizer?: Block;
}

export interface ReturnStmt extends Base<'Return'> {
  arg?: Expr;
}

export interface ThrowStmt extends Base<'Throw'> {
  arg: Expr;
}

export interface BreakStmt extends Base<'Break'> {
  label?: Ident;
}

export interface ContinueStmt extends Base<'Continue'> {
  label?: Ident;
}

export interface LabeledStmt extends Base<'Labeled'> {
  label: Ident;
  body: Stmt;
}

export interface WithStmt extends Base<'With'> {
  object: Expr;
  body: Stmt;
}

export interface DebuggerStmt extends Base<'Debugger'> {}

export interface Program extends Base<'Program'> {
  body: Stmt[];
}

export type Expr =
  | Ident | PrivateIdent | Literal | ThisExpr | SuperExpr | Missing
  | ArrayExpr | ObjectExpr | FunctionExpr | ArrowFunction | ClassExpr
  | CallExpr | NewExpr | MemberExpr | UnaryExpr | UpdateExpr | BinaryExpr
  | LogicalExpr | AssignExpr | ConditionalExpr | SequenceExpr | AwaitExpr
  | YieldExpr | SpreadExpr | TaggedTemplateExpr | AsExpr | SatisfiesExpr
  | NonNullExpr | TypeAssertion | JsxElement | JsxFragment;

export type Stmt =
  | Block | EmptyStmt | ExprStmt | VarDecl | FunctionDecl | ClassDecl
  | InterfaceDecl | TypeAliasDecl | EnumDecl | NamespaceDecl
  | ImportDecl | ExportDecl | IfStmt | SwitchStmt | ForStmt | ForInStmt
  | ForOfStmt | WhileStmt | DoWhileStmt | TryStmt | ReturnStmt | ThrowStmt
  | BreakStmt | ContinueStmt | LabeledStmt | WithStmt | DebuggerStmt;

export type Node =
  | Program | Stmt | Expr | Pattern | TypeNode | TypeParam | TypeMember
  | Param | Decorator | Prop | JsxAttr | ObjectPatternProp | ClassMember
  | VarDeclarator | EnumMember | ImportSpecifier | ExportSpecifier
  | SwitchCase | CatchClause;

export interface SyntaxError {
  message: string;
  start: number;
  end: number;
}

/** Visits every direct child node of `node` without allocating an intermediate array. */
export function eachChild(node: Node, visit: (child: Node) => void): void {
  switch (node.kind) {
    case 'Ident':
    case 'PrivateIdent':
    case 'This':
    case 'Super':
    case 'Missing':
    case 'Empty':
    case 'Debugger':
      return;
    case 'Literal':
      if (node.parts) {
        for (const p of node.parts) visit(p);
      }
      return;
    case 'TypeNode':
      for (const n of node.names) visit(n);
      if (node.members) {
        for (const m of node.members) visit(m);
      }
      return;
    case 'TypeParam':
      visit(node.name);
      if (node.constraint) visit(node.constraint);
      if (node.default) visit(node.default);
      return;
    case 'TypeMember':
      if (node.name) visit(node.name);
      if (node.params) for (const p of node.params) visit(p);
      if (node.type) visit(node.type);
      if (node.returnType) visit(node.returnType);
      return;
    case 'Param':
      if (node.decorators) for (const d of node.decorators) visit(d);
      visit(node.pattern);
      if (node.type) visit(node.type);
      if (node.default) visit(node.default);
      return;
    case 'Decorator':
      visit(node.expr);
      return;
    case 'Array':
      for (const item of node.items) if (item) visit(item);
      return;
    case 'Prop':
      if (node.key) visit(node.key);
      if (node.params) for (const p of node.params) visit(p);
      if (node.returnType) visit(node.returnType);
      if (node.value) visit(node.value);
      if (node.body) visit(node.body);
      return;
    case 'Object':
      for (const prop of node.props) visit(prop);
      return;
    case 'FunctionExpr':
      if (node.name) visit(node.name);
      if (node.typeParams) for (const tp of node.typeParams) visit(tp);
      for (const p of node.params) visit(p);
      if (node.returnType) visit(node.returnType);
      visit(node.body);
      return;
    case 'ArrowFunction':
      if (node.typeParams) for (const tp of node.typeParams) visit(tp);
      for (const p of node.params) visit(p);
      if (node.returnType) visit(node.returnType);
      visit(node.body);
      return;
    case 'ClassExpr':
    case 'ClassDecl':
      if (node.decorators) for (const d of node.decorators) visit(d);
      if (node.name) visit(node.name);
      if (node.typeParams) for (const tp of node.typeParams) visit(tp);
      if (node.superClass) visit(node.superClass);
      if (node.superTypeArgs) for (const ta of node.superTypeArgs) visit(ta);
      if (node.implements) for (const im of node.implements) visit(im);
      for (const m of node.members) visit(m);
      return;
    case 'Call':
      visit(node.callee);
      if (node.typeArgs) for (const ta of node.typeArgs) visit(ta);
      for (const a of node.args) visit(a);
      return;
    case 'New':
      visit(node.callee);
      if (node.typeArgs) for (const ta of node.typeArgs) visit(ta);
      for (const a of node.args) visit(a);
      return;
    case 'Member':
      visit(node.object);
      visit(node.property);
      return;
    case 'Unary':
    case 'Update':
      visit(node.operand);
      return;
    case 'Binary':
    case 'Logical':
    case 'Assign':
      visit(node.left);
      visit(node.right);
      return;
    case 'Conditional':
      visit(node.test);
      visit(node.consequent);
      visit(node.alternate);
      return;
    case 'Sequence':
      for (const e of node.exprs) visit(e);
      return;
    case 'Await':
    case 'Spread':
      visit(node.arg);
      return;
    case 'Yield':
      if (node.arg) visit(node.arg);
      return;
    case 'TaggedTemplate':
      visit(node.tag);
      visit(node.quasi);
      return;
    case 'AsExpr':
    case 'SatisfiesExpr':
      visit(node.expr);
      visit(node.type);
      return;
    case 'NonNull':
      visit(node.expr);
      return;
    case 'TypeAssertion':
      visit(node.type);
      visit(node.expr);
      return;
    case 'JsxAttr':
      if (node.name) visit(node.name);
      if (node.value) visit(node.value);
      return;
    case 'JsxElement':
      visit(node.tag);
      for (const a of node.attrs) visit(a);
      for (const c of node.children) visit(c);
      return;
    case 'JsxFragment':
      for (const c of node.children) visit(c);
      return;
    case 'ArrayPattern':
      for (const item of node.items) if (item) visit(item);
      return;
    case 'ObjectPatternProp':
      if (node.key) visit(node.key);
      visit(node.value);
      return;
    case 'ObjectPattern':
      for (const p of node.props) visit(p);
      return;
    case 'RestPattern':
      visit(node.arg);
      return;
    case 'AssignPattern':
      visit(node.left);
      visit(node.right);
      return;
    case 'MethodDef':
      if (node.decorators) for (const d of node.decorators) visit(d);
      visit(node.name);
      if (node.typeParams) for (const tp of node.typeParams) visit(tp);
      for (const p of node.params) visit(p);
      if (node.returnType) visit(node.returnType);
      if (node.body) visit(node.body);
      return;
    case 'FieldDef':
      if (node.decorators) for (const d of node.decorators) visit(d);
      visit(node.name);
      if (node.type) visit(node.type);
      if (node.init) visit(node.init);
      return;
    case 'StaticBlock':
      for (const s of node.body) visit(s);
      return;
    case 'IndexSignature':
      visit(node.param);
      visit(node.type);
      return;
    case 'Block':
    case 'Program':
      for (const s of node.body) visit(s);
      return;
    case 'ExprStmt':
      visit(node.expr);
      return;
    case 'VarDeclarator':
      visit(node.id);
      if (node.type) visit(node.type);
      if (node.init) visit(node.init);
      return;
    case 'VarDecl':
      for (const d of node.decls) visit(d);
      return;
    case 'FunctionDecl':
      if (node.name) visit(node.name);
      if (node.typeParams) for (const tp of node.typeParams) visit(tp);
      for (const p of node.params) visit(p);
      if (node.returnType) visit(node.returnType);
      if (node.body) visit(node.body);
      return;
    case 'InterfaceDecl':
      visit(node.name);
      if (node.typeParams) for (const tp of node.typeParams) visit(tp);
      for (const ext of node.extends) visit(ext);
      for (const m of node.members) visit(m);
      return;
    case 'TypeAliasDecl':
      visit(node.name);
      if (node.typeParams) for (const tp of node.typeParams) visit(tp);
      visit(node.type);
      return;
    case 'EnumMember':
      visit(node.name);
      if (node.init) visit(node.init);
      return;
    case 'EnumDecl':
      visit(node.name);
      for (const m of node.members) visit(m);
      return;
    case 'NamespaceDecl':
      visit(node.name);
      if (node.body) for (const s of node.body) visit(s);
      return;
    case 'ImportSpecifier':
      if (node.imported && node.imported !== node.local) visit(node.imported);
      visit(node.local);
      return;
    case 'ImportDecl':
      for (const s of node.specifiers) visit(s);
      visit(node.source);
      return;
    case 'ExportSpecifier':
      visit(node.local);
      visit(node.exported);
      return;
    case 'ExportDecl':
      if (node.decl) visit(node.decl);
      if (node.specifiers) for (const s of node.specifiers) visit(s);
      if (node.namespaceAlias) visit(node.namespaceAlias);
      if (node.source) visit(node.source);
      return;
    case 'If':
      visit(node.test);
      visit(node.consequent);
      if (node.alternate) visit(node.alternate);
      return;
    case 'SwitchCase':
      if (node.test) visit(node.test);
      for (const s of node.consequent) visit(s);
      return;
    case 'Switch':
      visit(node.discriminant);
      for (const c of node.cases) visit(c);
      return;
    case 'For':
      if (node.init) visit(node.init);
      if (node.test) visit(node.test);
      if (node.update) visit(node.update);
      visit(node.body);
      return;
    case 'ForIn':
    case 'ForOf':
      visit(node.left);
      visit(node.right);
      visit(node.body);
      return;
    case 'While':
      visit(node.test);
      visit(node.body);
      return;
    case 'DoWhile':
      visit(node.body);
      visit(node.test);
      return;
    case 'Catch':
      if (node.param) visit(node.param);
      if (node.paramType) visit(node.paramType);
      visit(node.body);
      return;
    case 'Try':
      visit(node.block);
      if (node.handler) visit(node.handler);
      if (node.finalizer) visit(node.finalizer);
      return;
    case 'Return':
      if (node.arg) visit(node.arg);
      return;
    case 'Throw':
      visit(node.arg);
      return;
    case 'Break':
    case 'Continue':
      if (node.label) visit(node.label);
      return;
    case 'Labeled':
      visit(node.label);
      visit(node.body);
      return;
    case 'With':
      visit(node.object);
      visit(node.body);
      return;
  }
}

export function children(node: Node): Node[] {
  const list: Node[] = [];
  eachChild(node, (c) => list.push(c));
  return list;
}

/** Pre-order depth-first traversal. Returning `false` skips a subtree. */
export function walk(root: Node, visit: (node: Node) => boolean | void): void {
  const step = (node: Node): void => {
    if (visit(node) === false) {
      return;
    }
    eachChild(node, step);
  };
  step(root);
}

/**
 * Pre-order depth-first traversal maintaining the ancestor path stack in O(1)
 * per node (avoiding quadratic `pathAt(root, node.start)` calls inside walks).
 */
export function walkWithPath(root: Node, visit: (node: Node, path: readonly Node[]) => boolean | void): void {
  const stack: Node[] = [];
  const step = (node: Node): void => {
    stack.push(node);
    if (visit(node, stack) !== false) {
      eachChild(node, step);
    }
    stack.pop();
  };
  step(root);
}

function bsearchSpan<T extends Span>(list: readonly T[], offset: number): T | undefined {
  let low = 0;
  let high = list.length - 1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    const item = list[mid];
    if (offset < item.start) {
      high = mid - 1;
    } else if (offset > item.end) {
      low = mid + 1;
    } else {
      return item;
    }
  }
  return undefined;
}

/**
 * Returns the path of AST nodes from `root` down to the innermost node covering
 * `offset`. Uses binary search on large statement/member/property lists so lookups are O(log n).
 */
export function pathAt(root: Node, offset: number): Node[] {
  const path: Node[] = [];
  let current: Node | undefined = root;
  while (current) {
    path.push(current);
    // Fast O(log n) binary search for large Program / Block / Object / Class member lists.
    if ((current.kind === 'Program' || current.kind === 'Block') && current.body.length > 16) {
      current = bsearchSpan(current.body, offset);
      continue;
    }
    if (current.kind === 'Object' && current.props.length > 16) {
      current = bsearchSpan(current.props, offset);
      continue;
    }
    if ((current.kind === 'ClassDecl' || current.kind === 'ClassExpr') && current.members.length > 16) {
      const m: Node | undefined = bsearchSpan(current.members, offset);
      if (m) {
        current = m;
        continue;
      }
    }
    let next: Node | undefined;
    eachChild(current, (child) => {
      if (!next && child.start <= offset && offset <= child.end) {
        next = child;
      }
    });
    current = next;
  }
  return path;
}
