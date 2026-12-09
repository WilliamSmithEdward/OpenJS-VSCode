/**
 * Tolerant recursive-descent + Pratt parser for JavaScript, TypeScript, JSX,
 * TSX, and `.d.ts` declaration files.
 *
 * Zero dependencies, depth-guarded, always makes forward progress on invalid
 * input, and attaches leading JSDoc comments to declarations and members.
 */
import type {
  ArrayExpr, ArrayPattern, ArrowFunction, AssignExpr,
  BinaryExpr, Block, CallExpr, CatchClause, ClassDecl, ClassExpr, ClassMember,
  ConditionalExpr, Decorator, EnumDecl, EnumMember, ExportDecl, ExportSpecifier,
  Expr, FunctionDecl, FunctionExpr, Ident, ImportDecl, ImportSpecifier,
  InterfaceDecl, JsxAttr, JsxElement, JsxFragment, Literal, MemberExpr, MethodDef,
  NamespaceDecl, NewExpr, ObjectExpr, ObjectPattern, ObjectPatternProp, Param,
  Pattern, PrivateIdent, Program, Prop, Stmt, SwitchCase, SyntaxError,
  TypeAliasDecl, TypeMember, TypeNode, TypeParam, VarDecl, VarDeclarator,
} from './ast';
import { lex, type Comment, type Token } from './lexer';

export interface ParseOptions {
  ts?: boolean;
  jsx?: boolean;
}

export interface ParseResult {
  program: Program;
  tokens: Token[];
  comments: Comment[];
  errors: SyntaxError[];
  tooDeep?: boolean;
}

const MAX_DEPTH = 256;

const ASSIGN_OPS = new Set([
  '=', '+=', '-=', '*=', '/=', '%=', '**=', '<<=', '>>=', '>>>=',
  '&=', '^=', '|=', '&&=', '||=', '??=',
]);

const MEMBER_MODIFIERS = new Set([
  'public', 'private', 'protected', 'readonly', 'static', 'abstract',
  'override', 'declare', 'accessor',
]);

function binaryPrec(op: string): number {
  switch (op) {
    case '??': return 3;
    case '||': return 4;
    case '&&': return 5;
    case '|': return 6;
    case '^': return 7;
    case '&': return 8;
    case '==': case '!=': case '===': case '!==': return 9;
    case '<': case '<=': case '>': case '>=': case 'in': case 'instanceof': return 10;
    case '<<': case '>>': case '>>>': return 11;
    case '+': case '-': return 12;
    case '*': case '/': case '%': return 13;
    case '**': return 14;
    default: return 0;
  }
}

export function parse(src: string, options: ParseOptions = {}): ParseResult {
  const ts = options.ts ?? true;
  const jsx = options.jsx ?? false;
  const { tokens, comments } = lex(src);
  const errors: SyntaxError[] = [];
  let pos = 0;
  let depth = 0;
  let tooDeep = false;

  // Map JSDoc comments to the token start they immediately precede.
  const jsdocs = comments.filter((c) => c.kind === 'jsdoc');
  let jsdocCursor = 0;
  const docBefore = (offset: number): string | undefined => {
    let found: Comment | undefined;
    while (jsdocCursor < jsdocs.length && jsdocs[jsdocCursor].end <= offset) {
      found = jsdocs[jsdocCursor];
      jsdocCursor++;
    }
    if (!found) {
      // Binary search fallback when backtracking moved `pos` backwards.
      let lo = 0;
      let hi = jsdocs.length - 1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (jsdocs[mid].end <= offset) {
          found = jsdocs[mid];
          lo = mid + 1;
        } else {
          hi = mid - 1;
        }
      }
    }
    if (!found) {
      return undefined;
    }
    // Zero-allocation check that only whitespace lies between `found.end` and `offset`.
    for (let k = found.end; k < offset; k++) {
      const c = src.charCodeAt(k);
      if (c !== 32 && c !== 9 && c !== 10 && c !== 13) return undefined;
    }
    return found.text;
  };

  const peek = (offset = 0): Token => tokens[Math.min(pos + offset, tokens.length - 1)];
  const atEof = (): boolean => peek().kind === 'eof';
  const next = (): Token => {
    const tok = peek();
    if (pos < tokens.length - 1) pos++;
    return tok;
  };
  const isPunct = (text: string, offset = 0): boolean => {
    const t = peek(offset);
    return t.kind === 'punct' && t.text === text;
  };
  const isKw = (text: string, offset = 0): boolean => {
    const t = peek(offset);
    return (t.kind === 'keyword' || t.kind === 'ident') && t.text === text;
  };
  const eatPunct = (text: string): boolean => {
    if (isPunct(text)) {
      next();
      return true;
    }
    return false;
  };
  /** Matches `>` or splits `>>`/`>>>` inside nested generic type arguments (`Promise<Array<T>>`). */
  const isCloseAngle = (): boolean => {
    const t = peek();
    return t.kind === 'punct' && (t.text === '>' || t.text === '>>' || t.text === '>>>');
  };
  const eatCloseAngle = (): boolean => {
    const t = peek();
    if (t.kind !== 'punct') return false;
    if (t.text === '>') {
      next();
      return true;
    }
    if (t.text === '>>' || t.text === '>>>') {
      const rest = t.text.slice(1);
      tokens.splice(
        pos,
        1,
        { kind: 'punct', text: '>', start: t.start, end: t.start + 1, lineBreakBefore: t.lineBreakBefore },
        { kind: 'punct', text: rest, start: t.start + 1, end: t.end, lineBreakBefore: false },
      );
      next();
      return true;
    }
    return false;
  };
  const eatKw = (text: string): boolean => {
    if (isKw(text)) {
      next();
      return true;
    }
    return false;
  };
  const error = (message: string, tok = peek()): void => {
    if (errors.length < 200) {
      errors.push({ message, start: tok.start, end: Math.max(tok.end, tok.start + 1) });
    }
  };
  const expectPunct = (text: string): boolean => {
    if (eatPunct(text)) return true;
    error(`Expected '${text}'`);
    return false;
  };
  const eatSemi = (): void => {
    if (isPunct(';')) {
      next();
    }
  };
  const canEndStmt = (): boolean => {
    const t = peek();
    return t.kind === 'eof' || t.lineBreakBefore || isPunct(';') || isPunct('}');
  };

  const enter = (): boolean => {
    if (tooDeep) return false;
    depth++;
    if (depth > MAX_DEPTH) {
      tooDeep = true;
      return false;
    }
    return true;
  };
  const leave = (): void => {
    depth--;
  };

  const parseIdent = (): Ident => {
    const tok = peek();
    if (tok.kind === 'ident' || tok.kind === 'keyword') {
      next();
      return { kind: 'Ident', name: tok.text, start: tok.start, end: tok.end };
    }
    error('Expected identifier');
    return { kind: 'Ident', name: '', start: tok.start, end: tok.start };
  };

  const parseDecorators = (): Decorator[] => {
    const list: Decorator[] = [];
    while (isPunct('@')) {
      const start = next().start;
      const expr = parseLeftHandSide();
      list.push({ kind: 'Decorator', expr, start, end: expr.end });
    }
    return list;
  };

  // ---------------------------------------------------------------------------
  // TypeScript Type Parsing
  // ---------------------------------------------------------------------------

  const parseTypeParams = (): TypeParam[] | undefined => {
    if (!ts || !isPunct('<')) return undefined;
    next(); // <
    const params: TypeParam[] = [];
    while (!atEof() && !isCloseAngle()) {
      const start = peek().start;
      // Optional variance/const modifiers: `const`, `in`, `out`, `in out`
      while (isKw('const') || isKw('in') || isKw('out')) {
        if (peek(1).kind === 'ident' || isKw('out', 1)) {
          next();
        } else {
          break;
        }
      }
      const name = parseIdent();
      let constraint: TypeNode | undefined;
      let def: TypeNode | undefined;
      if (eatKw('extends')) {
        constraint = parseType();
      }
      if (eatPunct('=')) {
        def = parseType();
      }
      const end = def?.end ?? constraint?.end ?? name.end;
      params.push({ kind: 'TypeParam', name, constraint, default: def, start, end });
      if (!eatPunct(',')) break;
    }
    eatCloseAngle();
    return params;
  };

  const parseTypeArgs = (): TypeNode[] => {
    next(); // <
    const args: TypeNode[] = [];
    while (!atEof() && !isCloseAngle()) {
      args.push(parseType());
      if (!eatPunct(',')) break;
    }
    eatCloseAngle();
    return args;
  };

  /** Parses a TypeScript type annotation, recording referenced names and inline object members. */
  const parseType = (stopAtAssign = false): TypeNode => {
    const start = peek().start;
    const names: Ident[] = [];
    let members: TypeMember[] | undefined;

    if (!enter()) {
      return { kind: 'TypeNode', text: '', names, start, end: start };
    }

    const parsePrimaryType = (): void => {
      if (tooDeep || atEof()) return;
      // Leading `|` or `&`
      while (isPunct('|') || isPunct('&')) next();
      // Prefix type operators
      while (isKw('readonly') || isKw('keyof') || isKw('unique') || isKw('infer') || isKw('asserts')) {
        next();
      }
      if (eatKw('typeof')) {
        if (isKw('import')) {
          next();
          if (eatPunct('(')) {
            while (!atEof() && !isPunct(')')) next();
            eatPunct(')');
          }
          while (eatPunct('.')) {
            if (peek().kind === 'ident' || peek().kind === 'keyword') next();
          }
          if (isPunct('<')) {
            const args = parseTypeArgs();
            for (const a of args) names.push(...a.names);
          }
        } else if (peek().kind === 'ident' || peek().kind === 'keyword') {
          names.push(parseIdent());
          while (eatPunct('.')) {
            if (peek().kind === 'ident' || peek().kind === 'keyword') next();
          }
          if (isPunct('<')) {
            const args = parseTypeArgs();
            for (const a of args) names.push(...a.names);
          }
        }
        return;
      }
      if (isKw('import') && isPunct('(', 1)) {
        next();
        skipBalanced('(', ')', names);
        while (eatPunct('.')) {
          if (peek().kind === 'ident' || peek().kind === 'keyword') {
            names.push(parseIdent());
          }
        }
        if (isPunct('<')) {
          const args = parseTypeArgs();
          for (const a of args) names.push(...a.names);
        }
        return;
      }
      if (eatKw('new') || eatKw('abstract')) {
        if (isKw('new')) next();
        if (isPunct('<')) parseTypeParams();
        if (isPunct('(')) {
          skipBalanced('(', ')', names);
          if (eatPunct('=>')) parseType(stopAtAssign);
        }
        return;
      }
      if (isPunct('<')) {
        parseTypeParams();
        if (isPunct('(')) {
          skipBalanced('(', ')', names);
          if (eatPunct('=>')) parseType(stopAtAssign);
        }
        return;
      }
      if (isPunct('(')) {
        skipBalanced('(', ')', names);
        if (eatPunct('=>')) {
          const ret = parseType(stopAtAssign);
          names.push(...ret.names);
        }
        return;
      }
      if (isPunct('{')) {
        const parsedMembers = parseTypeBody(names);
        if (!members) members = parsedMembers;
        return;
      }
      if (isPunct('[')) {
        skipBalanced('[', ']', names);
        return;
      }
      if (peek().kind === 'string' || peek().kind === 'number' || peek().kind === 'bigint' || peek().kind === 'templateNoSub') {
        next();
        return;
      }
      if (peek().kind === 'templateHead') {
        next();
        while (!atEof()) {
          const sub = parseType(stopAtAssign);
          names.push(...sub.names);
          if (peek().kind === 'templateMiddle') {
            next();
          } else if (peek().kind === 'templateTail') {
            next();
            break;
          } else {
            break;
          }
        }
        return;
      }
      if (isPunct('-')) {
        next();
        if (peek().kind === 'number' || peek().kind === 'bigint') next();
        return;
      }
      if (peek().kind === 'ident' || peek().kind === 'keyword') {
        const id = parseIdent();
        names.push(id);
        while (eatPunct('.')) {
          if (peek().kind === 'ident' || peek().kind === 'keyword') {
            names.push(parseIdent());
          }
        }
        if (isPunct('<')) {
          const args = parseTypeArgs();
          for (const a of args) names.push(...a.names);
        }
        // Type predicate: `x is Foo`
        if (isKw('is') && !peek().lineBreakBefore) {
          next();
          const pred = parseType(stopAtAssign);
          names.push(...pred.names);
        }
        return;
      }
      // Fallback: consume one token if not a closing delimiter.
      if (!isPunct(')') && !isPunct('}') && !isPunct(']') && !isPunct(',') && !isPunct(';') && !isPunct('>')) {
        next();
      }
    };

    const parsePostfixType = (): void => {
      parsePrimaryType();
      while (!atEof() && !tooDeep) {
        if (isPunct('[')) {
          skipBalanced('[', ']', names);
        } else {
          break;
        }
      }
    };

    parsePostfixType();
    while (!atEof() && !tooDeep) {
      if (isPunct('|') || isPunct('&')) {
        next();
        parsePostfixType();
      } else if (isKw('extends') && !peek().lineBreakBefore) {
        next();
        const check = parseType(stopAtAssign);
        names.push(...check.names);
        if (eatPunct('?')) {
          const t = parseType(stopAtAssign);
          names.push(...t.names);
          if (eatPunct(':')) {
            const f = parseType(stopAtAssign);
            names.push(...f.names);
          }
        }
        break;
      } else {
        break;
      }
    }

    const end = pos > 0 ? tokens[pos - 1].end : start;
    leave();
    return { kind: 'TypeNode', text: src.slice(start, end).trim(), names, members, start, end };
  };

  /** Skips balanced `open..close` tokens inside type annotations while collecting referenced identifiers. */
  const skipBalanced = (open: string, close: string, names: Ident[]): void => {
    if (!eatPunct(open)) return;
    let level = 1;
    while (!atEof() && level > 0) {
      const tok = peek();
      if (tok.kind === 'punct' && tok.text === open) {
        level++;
        next();
      } else if (tok.kind === 'punct' && tok.text === close) {
        level--;
        next();
      } else if (tok.kind === 'ident') {
        names.push({ kind: 'Ident', name: tok.text, start: tok.start, end: tok.end });
        next();
      } else {
        next();
      }
    }
  };

  /** Parses `{ ... }` of an interface or object type literal. */
  const parseTypeBody = (outerNames?: Ident[]): TypeMember[] => {
    const members: TypeMember[] = [];
    if (!expectPunct('{')) return members;
    while (!atEof() && !isPunct('}') && !tooDeep) {
      const mStart = peek().start;
      const doc = docBefore(mStart);
      if (eatPunct(';') || eatPunct(',')) continue;

      let readonly = false;
      if (isKw('readonly') && !isPunct(':', 1) && !isPunct('?', 1) && !isPunct('(', 1)) {
        readonly = true;
        next();
      }
      // Call signature `(...): T` or `<T>(...): U`
      if (isPunct('(') || isPunct('<')) {
        if (isPunct('<')) parseTypeParams();
        const params = parseParamList();
        const returnType = eatPunct(':') ? parseType() : undefined;
        if (returnType && outerNames) outerNames.push(...returnType.names);
        eatPunct(';') || eatPunct(',');
        const end = pos > 0 ? tokens[pos - 1].end : mStart;
        members.push({ kind: 'TypeMember', memberKind: 'call', params, returnType, doc, start: mStart, end });
        continue;
      }
      // Construct signature `new (...): T`
      if (isKw('new') && (isPunct('(', 1) || isPunct('<', 1))) {
        next();
        if (isPunct('<')) parseTypeParams();
        const params = parseParamList();
        const returnType = eatPunct(':') ? parseType() : undefined;
        if (returnType && outerNames) outerNames.push(...returnType.names);
        eatPunct(';') || eatPunct(',');
        const end = pos > 0 ? tokens[pos - 1].end : mStart;
        members.push({ kind: 'TypeMember', memberKind: 'construct', params, returnType, doc, start: mStart, end });
        continue;
      }
      // Index signature `[key: string]: T` or mapped type `[K in keyof T]: T[K]`
      if (isPunct('[')) {
        skipBalanced('[', ']', outerNames ?? []);
        eatPunct('?') || eatPunct('-');
        if (isPunct('?')) next();
        const type = eatPunct(':') ? parseType() : undefined;
        if (type && outerNames) outerNames.push(...type.names);
        eatPunct(';') || eatPunct(',');
        const end = pos > 0 ? tokens[pos - 1].end : mStart;
        members.push({ kind: 'TypeMember', memberKind: 'index', readonly, type, doc, start: mStart, end });
        continue;
      }
      // Optional `get` / `set` accessor in interface
      if ((isKw('get') || isKw('set')) && (peek(1).kind === 'ident' || peek(1).kind === 'string')) {
        next();
      }
      // Property or method member
      let name: Ident | undefined;
      if (peek().kind === 'ident' || peek().kind === 'keyword') {
        name = parseIdent();
      } else if (peek().kind === 'string' || peek().kind === 'number') {
        const t = next();
        name = { kind: 'Ident', name: t.text.replace(/^['"]|['"]$/g, ''), start: t.start, end: t.end };
      } else {
        // Recover from unexpected token inside type body
        next();
        continue;
      }
      const optional = eatPunct('?');
      if (isPunct('<') || isPunct('(')) {
        if (isPunct('<')) parseTypeParams();
        const params = parseParamList();
        const returnType = eatPunct(':') ? parseType() : undefined;
        if (returnType && outerNames) outerNames.push(...returnType.names);
        eatPunct(';') || eatPunct(',');
        const end = pos > 0 ? tokens[pos - 1].end : mStart;
        members.push({
          kind: 'TypeMember',
          memberKind: 'method',
          name,
          optional,
          readonly,
          params,
          returnType,
          doc,
          start: mStart,
          end,
        });
      } else {
        const type = eatPunct(':') ? parseType() : undefined;
        if (type && outerNames) outerNames.push(...type.names);
        eatPunct(';') || eatPunct(',');
        const end = pos > 0 ? tokens[pos - 1].end : mStart;
        members.push({
          kind: 'TypeMember',
          memberKind: 'property',
          name,
          optional,
          readonly,
          type,
          doc,
          start: mStart,
          end,
        });
      }
    }
    eatPunct('}');
    return members;
  };

  // ---------------------------------------------------------------------------
  // Patterns & Parameters
  // ---------------------------------------------------------------------------

  const parsePattern = (allowDefault = true): Pattern => {
    const start = peek().start;
    if (isPunct('{')) {
      next();
      const props: ObjectPatternProp[] = [];
      while (!atEof() && !isPunct('}') && !tooDeep) {
        const pStart = peek().start;
        if (eatPunct('...')) {
          const arg = parsePattern();
          props.push({ kind: 'ObjectPatternProp', value: arg, rest: true, start: pStart, end: arg.end });
        } else {
          let computed = false;
          let key: Expr;
          if (eatPunct('[')) {
            computed = true;
            key = parseAssignExpr();
            expectPunct(']');
          } else if (peek().kind === 'string' || peek().kind === 'number') {
            const t = next();
            key = { kind: 'Literal', type: t.kind === 'string' ? 'string' : 'number', raw: t.text, start: t.start, end: t.end };
          } else {
            key = parseIdent();
          }
          if (eatPunct(':')) {
            const value = parsePattern();
            props.push({ kind: 'ObjectPatternProp', key, value, computed, start: pStart, end: value.end });
          } else if (key.kind === 'Ident') {
            let value: Pattern = key;
            if (eatPunct('=')) {
              const right = parseAssignExpr();
              value = { kind: 'AssignPattern', left: key, right, start: key.start, end: right.end };
            }
            props.push({ kind: 'ObjectPatternProp', key, value, shorthand: true, start: pStart, end: value.end });
          } else {
            error('Expected : in object pattern');
            break;
          }
        }
        if (!eatPunct(',')) break;
      }
      const end = peek().end;
      expectPunct('}');
      const pat: ObjectPattern = { kind: 'ObjectPattern', props, start, end };
      if (allowDefault && eatPunct('=')) {
        const right = parseAssignExpr();
        return { kind: 'AssignPattern', left: pat, right, start, end: right.end };
      }
      return pat;
    }

    if (isPunct('[')) {
      next();
      const items: (Pattern | null)[] = [];
      while (!atEof() && !isPunct(']') && !tooDeep) {
        if (isPunct(',')) {
          items.push(null);
          next();
          continue;
        }
        if (eatPunct('...')) {
          const arg = parsePattern();
          items.push({ kind: 'RestPattern', arg, start: arg.start - 3, end: arg.end });
        } else {
          items.push(parsePattern());
        }
        if (!eatPunct(',')) break;
      }
      const end = peek().end;
      expectPunct(']');
      const pat: ArrayPattern = { kind: 'ArrayPattern', items, start, end };
      if (allowDefault && eatPunct('=')) {
        const right = parseAssignExpr();
        return { kind: 'AssignPattern', left: pat, right, start, end: right.end };
      }
      return pat;
    }

    const id = parseIdent();
    if (allowDefault && eatPunct('=')) {
      const right = parseAssignExpr();
      return { kind: 'AssignPattern', left: id, right, start, end: right.end };
    }
    return id;
  };

  const parseParamList = (): Param[] => {
    const params: Param[] = [];
    if (!expectPunct('(')) return params;
    while (!atEof() && !isPunct(')') && !tooDeep) {
      const start = peek().start;
      const decorators = parseDecorators();
      const modifiers: string[] = [];
      if (ts) {
        while (
          (isKw('public') || isKw('private') || isKw('protected') || isKw('readonly') || isKw('override'))
          && !isPunct(':', 1) && !isPunct(',', 1) && !isPunct(')', 1) && !isPunct('=', 1) && !isPunct('?', 1)
        ) {
          modifiers.push(next().text);
        }
      }
      const rest = eatPunct('...');
      const pattern = parsePattern();
      const optional = ts && eatPunct('?');
      const type = ts && eatPunct(':') ? parseType() : undefined;
      let def: Expr | undefined;
      if (pattern.kind === 'AssignPattern') {
        def = pattern.right;
      } else if (eatPunct('=')) {
        def = parseAssignExpr();
      }
      const end = def?.end ?? type?.end ?? pattern.end;
      params.push({
        kind: 'Param',
        pattern: pattern.kind === 'AssignPattern' ? pattern.left : pattern,
        type,
        default: def,
        rest: rest || undefined,
        optional: optional || undefined,
        modifiers: modifiers.length ? modifiers : undefined,
        decorators: decorators.length ? decorators : undefined,
        start,
        end,
      });
      if (!eatPunct(',')) break;
    }
    expectPunct(')');
    return params;
  };

  // ---------------------------------------------------------------------------
  // Statements & Declarations
  // ---------------------------------------------------------------------------

  const parseBlock = (): Block => {
    const start = peek().start;
    expectPunct('{');
    const body: Stmt[] = [];
    if (enter()) {
      while (!atEof() && !isPunct('}') && !tooDeep) {
        const before = pos;
        body.push(parseStmt());
        if (pos === before) {
          next();
        }
      }
      leave();
    }
    const end = peek().end;
    expectPunct('}');
    return { kind: 'Block', body, start, end };
  };

  const parseVarDecl = (declKind: VarDecl['declKind'], isDeclare = false, doc?: string): VarDecl => {
    const start = peek().start;
    next(); // var/let/const/using
    if (declKind === 'await using') {
      next(); // using
    }
    const decls: VarDeclarator[] = [];
    do {
      const dStart = peek().start;
      const id = parsePattern(false);
      const definite = ts && eatPunct('!');
      const type = ts && eatPunct(':') ? parseType() : undefined;
      const init = eatPunct('=') ? parseAssignExpr() : undefined;
      const end = init?.end ?? type?.end ?? id.end;
      decls.push({ kind: 'VarDeclarator', id, type, definite: definite || undefined, init, start: dStart, end });
    } while (eatPunct(','));
    const end = decls[decls.length - 1]?.end ?? start;
    return { kind: 'VarDecl', declKind, decls, declare: isDeclare || undefined, doc, start, end };
  };

  const parseFunctionDecl = (async = false, isDeclare = false, doc?: string): FunctionDecl => {
    const start = peek().start;
    next(); // function
    const generator = eatPunct('*');
    const name = !isPunct('(') && !isPunct('<') ? parseIdent() : undefined;
    const typeParams = parseTypeParams();
    const params = parseParamList();
    const returnType = ts && eatPunct(':') ? parseType() : undefined;
    const body = isPunct('{') ? parseBlock() : undefined;
    if (!body) eatSemi();
    const end = body?.end ?? returnType?.end ?? (pos > 0 ? tokens[pos - 1].end : start);
    return {
      kind: 'FunctionDecl',
      name,
      async: async || undefined,
      generator: generator || undefined,
      declare: isDeclare || undefined,
      typeParams,
      params,
      returnType,
      body,
      doc,
      start,
      end,
    };
  };

  const parseClassMembers = (): ClassMember[] => {
    const members: ClassMember[] = [];
    if (!expectPunct('{')) return members;
    while (!atEof() && !isPunct('}') && !tooDeep) {
      if (eatPunct(';')) continue;
      const mStart = peek().start;
      const doc = docBefore(mStart);
      const decorators = parseDecorators();

      // Static initialization block: `static { ... }`
      if (isKw('static') && isPunct('{', 1)) {
        next();
        const blk = parseBlock();
        members.push({ kind: 'StaticBlock', body: blk.body, start: mStart, end: blk.end });
        continue;
      }

      const modifiers: string[] = [];
      while (MEMBER_MODIFIERS.has(peek().text) && (peek().kind === 'ident' || peek().kind === 'keyword')) {
        // Stop if this word is actually the member name (followed by `(`, `:`, `=`, `;`, `?`, `!`, `<`)
        const nxt = peek(1);
        if (nxt.kind === 'punct' && (nxt.text === '(' || nxt.text === ':' || nxt.text === '=' || nxt.text === ';' || nxt.text === '?' || nxt.text === '!' || nxt.text === '<' || nxt.text === '}')) {
          break;
        }
        modifiers.push(next().text);
      }

      // Index signature: `[key: string]: T;`
      if (ts && isPunct('[') && peek(1).kind === 'ident' && isPunct(':', 2)) {
        next(); // [
        const pStart = peek().start;
        const pattern = parseIdent();
        next(); // :
        const pType = parseType();
        expectPunct(']');
        expectPunct(':');
        const valueType = parseType();
        eatSemi();
        const param: Param = { kind: 'Param', pattern, type: pType, start: pStart, end: pType.end };
        members.push({ kind: 'IndexSignature', modifiers, param, type: valueType, doc, start: mStart, end: valueType.end });
        continue;
      }

      let async = false;
      if (
        isKw('async') && !peek(1).lineBreakBefore
        && !isPunct('(', 1) && !isPunct(':', 1) && !isPunct('=', 1)
        && !isPunct(';', 1) && !isPunct('?', 1) && !isPunct('!', 1)
      ) {
        async = true;
        next();
      }
      let methodKind: MethodDef['methodKind'] = 'method';
      if (
        (isKw('get') || isKw('set'))
        && !isPunct('(', 1) && !isPunct(':', 1) && !isPunct('=', 1)
        && !isPunct(';', 1) && !isPunct('<', 1) && !isPunct('?', 1) && !isPunct('!', 1)
      ) {
        methodKind = next().text as 'get' | 'set';
      }
      const generator = eatPunct('*');

      let computed = false;
      let name: Expr;
      if (eatPunct('[')) {
        computed = true;
        name = parseAssignExpr();
        expectPunct(']');
      } else if (peek().kind === 'privateIdent') {
        const t = next();
        name = { kind: 'PrivateIdent', name: t.text, start: t.start, end: t.end };
      } else if (peek().kind === 'string' || peek().kind === 'number') {
        const t = next();
        name = { kind: 'Literal', type: t.kind === 'string' ? 'string' : 'number', raw: t.text, start: t.start, end: t.end };
      } else if (peek().kind === 'ident' || peek().kind === 'keyword') {
        name = parseIdent();
      } else {
        error('Expected class member name');
        next();
        continue;
      }

      if (name.kind === 'Ident' && name.name === 'constructor' && methodKind === 'method') {
        methodKind = 'constructor';
      }

      const optional = ts && eatPunct('?');
      if (isPunct('(') || isPunct('<')) {
        const typeParams = parseTypeParams();
        const params = parseParamList();
        const returnType = ts && eatPunct(':') ? parseType() : undefined;
        const body = isPunct('{') ? parseBlock() : undefined;
        if (!body) eatSemi();
        const end = body?.end ?? returnType?.end ?? (pos > 0 ? tokens[pos - 1].end : mStart);
        members.push({
          kind: 'MethodDef',
          name,
          computed: computed || undefined,
          methodKind,
          modifiers,
          async: async || undefined,
          generator: generator || undefined,
          optional: optional || undefined,
          typeParams,
          params,
          returnType,
          body,
          decorators: decorators.length ? decorators : undefined,
          doc,
          start: mStart,
          end,
        });
      } else {
        const definite = ts && eatPunct('!');
        const type = ts && eatPunct(':') ? parseType() : undefined;
        const init = eatPunct('=') ? parseAssignExpr() : undefined;
        eatSemi();
        const end = init?.end ?? type?.end ?? name.end;
        members.push({
          kind: 'FieldDef',
          name,
          computed: computed || undefined,
          modifiers,
          optional: optional || undefined,
          definite: definite || undefined,
          type,
          init,
          decorators: decorators.length ? decorators : undefined,
          doc,
          start: mStart,
          end,
        });
      }
    }
    expectPunct('}');
    return members;
  };

  const parseClassDecl = (abstract = false, isDeclare = false, decorators: Decorator[] = [], doc?: string): ClassDecl => {
    const start = decorators[0]?.start ?? peek().start;
    next(); // class
    const name = !isPunct('{') && !isPunct('<') && !isKw('extends') && !isKw('implements') ? parseIdent() : undefined;
    const typeParams = parseTypeParams();
    let superClass: Expr | undefined;
    let superTypeArgs: TypeNode[] | undefined;
    if (eatKw('extends')) {
      superClass = parseLeftHandSide();
      if (ts && isPunct('<')) {
        superTypeArgs = parseTypeArgs();
      }
    }
    let impls: TypeNode[] | undefined;
    if (ts && eatKw('implements')) {
      impls = [];
      do {
        impls.push(parseType());
      } while (eatPunct(','));
    }
    const members = parseClassMembers();
    const end = pos > 0 ? tokens[pos - 1].end : start;
    return {
      kind: 'ClassDecl',
      name,
      abstract: abstract || undefined,
      declare: isDeclare || undefined,
      typeParams,
      superClass,
      superTypeArgs,
      implements: impls,
      members,
      decorators: decorators.length ? decorators : undefined,
      doc,
      start,
      end,
    };
  };

  const parseInterfaceDecl = (isDeclare = false, doc?: string): InterfaceDecl => {
    const start = peek().start;
    next(); // interface
    const name = parseIdent();
    const typeParams = parseTypeParams();
    const ext: TypeNode[] = [];
    if (eatKw('extends')) {
      do {
        ext.push(parseType());
      } while (eatPunct(','));
    }
    const members = parseTypeBody();
    const end = pos > 0 ? tokens[pos - 1].end : start;
    return { kind: 'InterfaceDecl', name, declare: isDeclare || undefined, typeParams, extends: ext, members, doc, start, end };
  };

  const parseTypeAliasDecl = (isDeclare = false, doc?: string): TypeAliasDecl => {
    const start = peek().start;
    next(); // type
    const name = parseIdent();
    const typeParams = parseTypeParams();
    expectPunct('=');
    const type = parseType();
    eatSemi();
    return { kind: 'TypeAliasDecl', name, declare: isDeclare || undefined, typeParams, type, doc, start, end: type.end };
  };

  const parseEnumDecl = (isConst = false, isDeclare = false, doc?: string): EnumDecl => {
    const start = peek().start;
    next(); // enum
    const name = parseIdent();
    expectPunct('{');
    const members: EnumMember[] = [];
    while (!atEof() && !isPunct('}') && !tooDeep) {
      const mStart = peek().start;
      let mName: Ident | Literal;
      if (peek().kind === 'string') {
        const t = next();
        mName = { kind: 'Literal', type: 'string', raw: t.text, start: t.start, end: t.end };
      } else {
        mName = parseIdent();
      }
      const init = eatPunct('=') ? parseAssignExpr() : undefined;
      members.push({ kind: 'EnumMember', name: mName, init, start: mStart, end: init?.end ?? mName.end });
      if (!eatPunct(',')) break;
    }
    const end = peek().end;
    expectPunct('}');
    return { kind: 'EnumDecl', name, const: isConst || undefined, declare: isDeclare || undefined, members, doc, start, end };
  };

  const parseNamespaceDecl = (isDeclare = false, doc?: string): NamespaceDecl => {
    const start = peek().start;
    next(); // namespace | module
    let name: Ident | Literal;
    if (peek().kind === 'string') {
      const t = next();
      name = { kind: 'Literal', type: 'string', raw: t.text, start: t.start, end: t.end };
    } else {
      name = parseIdent();
      while (eatPunct('.')) {
        const part = parseIdent();
        name = { kind: 'Ident', name: `${name.name}.${part.name}`, start: name.start, end: part.end };
      }
    }
    let body: Stmt[] | undefined;
    if (isPunct('{')) {
      body = parseBlock().body;
    } else {
      eatSemi();
    }
    const end = pos > 0 ? tokens[pos - 1].end : start;
    return { kind: 'NamespaceDecl', name, declare: isDeclare || undefined, body, doc, start, end };
  };

  const parseImportDecl = (): ImportDecl => {
    const start = peek().start;
    next(); // import
    let isType = false;
    if (ts && isKw('type') && !isKw('from', 1) && !isPunct(',', 1)) {
      isType = true;
      next();
    }
    const specifiers: ImportSpecifier[] = [];

    // Side-effect import: `import 'pkg';`
    if (peek().kind === 'string') {
      const t = next();
      eatSemi();
      return {
        kind: 'ImportDecl',
        isType: isType || undefined,
        specifiers,
        source: { kind: 'Literal', type: 'string', raw: t.text, start: t.start, end: t.end },
        start,
        end: t.end,
      };
    }

    // `import x = require('...')` or `import x = A.B`
    if (peek().kind === 'ident' && isPunct('=', 1)) {
      const local = parseIdent();
      next(); // =
      if (eatKw('require') && eatPunct('(')) {
        const s = peek();
        const raw = s.kind === 'string' ? next().text : "''";
        eatPunct(')');
        eatSemi();
        return {
          kind: 'ImportDecl',
          specifiers: [{ kind: 'ImportSpecifier', specKind: 'default', local, start: local.start, end: local.end }],
          source: { kind: 'Literal', type: 'string', raw, start: s.start, end: s.end },
          start,
          end: pos > 0 ? tokens[pos - 1].end : start,
        };
      }
      // Namespace alias `import a = Foo.Bar;`
      const rhs = parseLeftHandSide();
      eatSemi();
      return {
        kind: 'ImportDecl',
        specifiers: [{ kind: 'ImportSpecifier', specKind: 'default', local, start: local.start, end: local.end }],
        source: { kind: 'Literal', type: 'string', raw: `""`, start: rhs.start, end: rhs.end },
        start,
        end: rhs.end,
      };
    }

    // Default import
    if (peek().kind === 'ident' || peek().kind === 'keyword') {
      const local = parseIdent();
      specifiers.push({ kind: 'ImportSpecifier', specKind: 'default', local, start: local.start, end: local.end });
      eatPunct(',');
    }
    // Namespace import: `* as ns`
    if (eatPunct('*')) {
      eatKw('as');
      const local = parseIdent();
      specifiers.push({ kind: 'ImportSpecifier', specKind: 'namespace', local, start: local.start, end: local.end });
    }
    // Named imports: `{ a, b as c, type D }`
    if (eatPunct('{')) {
      while (!atEof() && !isPunct('}')) {
        const sStart = peek().start;
        let specType = false;
        if (ts && isKw('type') && !isKw('as', 1) && !isPunct(',', 1) && !isPunct('}', 1)) {
          specType = true;
          next();
        }
        const imported = parseIdent();
        const local = eatKw('as') ? parseIdent() : imported;
        specifiers.push({
          kind: 'ImportSpecifier',
          specKind: 'named',
          imported,
          local,
          isType: specType || undefined,
          start: sStart,
          end: local.end,
        });
        if (!eatPunct(',')) break;
      }
      expectPunct('}');
    }

    eatKw('from');
    const srcTok = peek();
    let source: Literal;
    if (srcTok.kind === 'string') {
      next();
      source = { kind: 'Literal', type: 'string', raw: srcTok.text, start: srcTok.start, end: srcTok.end };
    } else {
      error('Expected module specifier string');
      source = { kind: 'Literal', type: 'string', raw: '""', start: srcTok.start, end: srcTok.start };
    }
    // Optional import attributes `with { type: 'json' }` or `assert { ... }`
    if ((isKw('with') || isKw('assert')) && isPunct('{', 1)) {
      next();
      parseObjectExpr();
    }
    eatSemi();
    const end = pos > 0 ? tokens[pos - 1].end : source.end;
    return { kind: 'ImportDecl', isType: isType || undefined, specifiers, source, start, end };
  };

  const parseExportDecl = (doc?: string): ExportDecl => {
    const start = peek().start;
    next(); // export
    let isType = false;
    if (ts && isKw('type') && (isPunct('{', 1) || isPunct('*', 1))) {
      isType = true;
      next();
    }
    // `export = expr`
    if (eatPunct('=')) {
      const expr = parseAssignExpr();
      eatSemi();
      return { kind: 'ExportDecl', exportKind: 'assign', decl: expr, doc, start, end: expr.end };
    }
    // `export default ...`
    if (eatKw('default')) {
      let decl: Stmt | Expr;
      if (isKw('function') || (isKw('async') && isKw('function', 1))) {
        const isAsync = isKw('async');
        if (isAsync) next();
        decl = parseFunctionDecl(isAsync, false, doc);
      } else if (isKw('class') || (isKw('abstract') && isKw('class', 1))) {
        const isAbs = isKw('abstract');
        if (isAbs) next();
        decl = parseClassDecl(isAbs, false, [], doc);
      } else {
        decl = parseAssignExpr();
        eatSemi();
      }
      return { kind: 'ExportDecl', exportKind: 'default', decl, doc, start, end: decl.end };
    }
    // `export * [as ns] from '...'`
    if (eatPunct('*')) {
      let namespaceAlias: Ident | undefined;
      if (eatKw('as')) {
        namespaceAlias = parseIdent();
      }
      eatKw('from');
      const s = peek();
      const source: Literal = s.kind === 'string'
        ? (next(), { kind: 'Literal', type: 'string', raw: s.text, start: s.start, end: s.end })
        : { kind: 'Literal', type: 'string', raw: '""', start: s.start, end: s.start };
      eatSemi();
      return { kind: 'ExportDecl', exportKind: 'all', isType: isType || undefined, namespaceAlias, source, doc, start, end: source.end };
    }
    // `export { a, b as c } [from '...']`
    if (eatPunct('{')) {
      const specifiers: ExportSpecifier[] = [];
      while (!atEof() && !isPunct('}')) {
        const sStart = peek().start;
        let specType = false;
        if (ts && isKw('type') && !isKw('as', 1) && !isPunct(',', 1) && !isPunct('}', 1)) {
          specType = true;
          next();
        }
        const local = parseIdent();
        const exported = eatKw('as') ? parseIdent() : local;
        specifiers.push({
          kind: 'ExportSpecifier',
          local,
          exported,
          isType: specType || undefined,
          start: sStart,
          end: exported.end,
        });
        if (!eatPunct(',')) break;
      }
      expectPunct('}');
      let source: Literal | undefined;
      if (eatKw('from') && peek().kind === 'string') {
        const s = next();
        source = { kind: 'Literal', type: 'string', raw: s.text, start: s.start, end: s.end };
      }
      eatSemi();
      return {
        kind: 'ExportDecl',
        exportKind: 'named',
        isType: isType || undefined,
        specifiers,
        source,
        doc,
        start,
        end: source?.end ?? (pos > 0 ? tokens[pos - 1].end : start),
      };
    }
    // `export <declaration>`
    const decl = parseStmt(doc);
    return { kind: 'ExportDecl', exportKind: 'decl', decl, doc, start, end: decl.end };
  };

  const parseStmt = (inheritedDoc?: string): Stmt => {
    const start = peek().start;
    const doc = inheritedDoc ?? docBefore(start);

    if (eatPunct(';')) {
      return { kind: 'Empty', start, end: start + 1 };
    }
    if (isPunct('{')) {
      return parseBlock();
    }

    // Decorators before class declaration
    if (isPunct('@')) {
      const decorators = parseDecorators();
      if (isKw('export')) {
        return parseExportDecl(doc);
      }
      const isAbs = ts && isKw('abstract') && isKw('class', 1);
      if (isAbs) next();
      if (isKw('class')) {
        return parseClassDecl(isAbs, false, decorators, doc);
      }
    }

    if (isKw('import') && !isPunct('(', 1) && !isPunct('.', 1)) {
      return parseImportDecl();
    }
    if (isKw('export')) {
      return parseExportDecl(doc);
    }

    // TypeScript `declare ...`
    if (ts && isKw('declare') && !peek(1).lineBreakBefore) {
      next();
      if (isKw('global') && isPunct('{', 1)) {
        const gStart = peek().start;
        const gName = parseIdent();
        const gBody = parseBlock().body;
        return { kind: 'NamespaceDecl', name: gName, declare: true, body: gBody, doc, start: gStart, end: pos > 0 ? tokens[pos - 1].end : gStart };
      }
      if (isKw('function') || (isKw('async') && isKw('function', 1))) {
        const isAsync = isKw('async');
        if (isAsync) next();
        return parseFunctionDecl(isAsync, true, doc);
      }
      if (isKw('class') || (isKw('abstract') && isKw('class', 1))) {
        const isAbs = isKw('abstract');
        if (isAbs) next();
        return parseClassDecl(isAbs, true, [], doc);
      }
      if (isKw('interface')) return parseInterfaceDecl(true, doc);
      if (isKw('type')) return parseTypeAliasDecl(true, doc);
      if (isKw('enum')) return parseEnumDecl(false, true, doc);
      if (isKw('const') && isKw('enum', 1)) {
        next();
        return parseEnumDecl(true, true, doc);
      }
      if (isKw('namespace') || isKw('module')) return parseNamespaceDecl(true, doc);
      if (isKw('var') || isKw('let') || isKw('const')) {
        const decl = parseVarDecl(peek().text as VarDecl['declKind'], true, doc);
        eatSemi();
        return decl;
      }
    }

    if (isKw('var') || isKw('let') || isKw('const')) {
      if (ts && isKw('const') && isKw('enum', 1) && !peek(1).lineBreakBefore) {
        next();
        return parseEnumDecl(true, false, doc);
      }
      const decl = parseVarDecl(peek().text as VarDecl['declKind'], false, doc);
      eatSemi();
      return decl;
    }
    if (isKw('using') && peek(1).kind === 'ident' && !peek(1).lineBreakBefore) {
      const decl = parseVarDecl('using', false, doc);
      eatSemi();
      return decl;
    }
    if (isKw('await') && isKw('using', 1) && peek(2).kind === 'ident' && !peek(1).lineBreakBefore) {
      const decl = parseVarDecl('await using', false, doc);
      eatSemi();
      return decl;
    }

    if (isKw('function')) {
      return parseFunctionDecl(false, false, doc);
    }
    if (isKw('async') && isKw('function', 1) && !peek(1).lineBreakBefore) {
      next();
      return parseFunctionDecl(true, false, doc);
    }
    if (isKw('class')) {
      return parseClassDecl(false, false, [], doc);
    }
    if (ts && isKw('abstract') && isKw('class', 1) && !peek(1).lineBreakBefore) {
      next();
      return parseClassDecl(true, false, [], doc);
    }
    if (ts && isKw('interface') && peek(1).kind === 'ident' && !peek(1).lineBreakBefore) {
      return parseInterfaceDecl(false, doc);
    }
    if (ts && isKw('type') && peek(1).kind === 'ident' && !peek(1).lineBreakBefore && (isPunct('=', 2) || isPunct('<', 2))) {
      return parseTypeAliasDecl(false, doc);
    }
    if (ts && isKw('enum') && peek(1).kind === 'ident' && !peek(1).lineBreakBefore) {
      return parseEnumDecl(false, false, doc);
    }
    if (ts && (isKw('namespace') || isKw('module')) && (peek(1).kind === 'ident' || peek(1).kind === 'string') && !peek(1).lineBreakBefore) {
      return parseNamespaceDecl(false, doc);
    }

    if (isKw('if')) {
      next();
      expectPunct('(');
      const test = parseExpr();
      expectPunct(')');
      const consequent = parseStmt();
      const alternate = eatKw('else') ? parseStmt() : undefined;
      return { kind: 'If', test, consequent, alternate, start, end: (alternate ?? consequent).end };
    }

    if (isKw('switch')) {
      next();
      expectPunct('(');
      const discriminant = parseExpr();
      expectPunct(')');
      expectPunct('{');
      const cases: SwitchCase[] = [];
      while (!atEof() && !isPunct('}') && !tooDeep) {
        const cStart = peek().start;
        let test: Expr | undefined;
        if (eatKw('case')) {
          test = parseExpr();
          expectPunct(':');
        } else if (eatKw('default')) {
          expectPunct(':');
        } else {
          error('Expected case or default');
          next();
          continue;
        }
        const consequent: Stmt[] = [];
        while (!atEof() && !isPunct('}') && !isKw('case') && !isKw('default') && !tooDeep) {
          const before = pos;
          consequent.push(parseStmt());
          if (pos === before) next();
        }
        const end = consequent[consequent.length - 1]?.end ?? (pos > 0 ? tokens[pos - 1].end : cStart);
        cases.push({ kind: 'SwitchCase', test, consequent, start: cStart, end });
      }
      const end = peek().end;
      expectPunct('}');
      return { kind: 'Switch', discriminant, cases, start, end };
    }

    if (isKw('for')) {
      next();
      const isAwait = eatKw('await');
      expectPunct('(');
      let init: VarDecl | Expr | undefined;
      if (!isPunct(';')) {
        if (isKw('var') || isKw('let') || isKw('const') || (isKw('using') && peek(1).kind === 'ident')) {
          init = parseVarDecl(peek().text as VarDecl['declKind']);
        } else {
          init = parseExpr(true);
        }
      }
      if (eatKw('in')) {
        const right = parseExpr();
        expectPunct(')');
        const body = parseStmt();
        return { kind: 'ForIn', left: (init ?? { kind: 'Ident', name: '', start, end: start }) as VarDecl | Pattern, right, body, start, end: body.end };
      }
      if (eatKw('of')) {
        const right = parseAssignExpr();
        expectPunct(')');
        const body = parseStmt();
        return { kind: 'ForOf', await: isAwait || undefined, left: (init ?? { kind: 'Ident', name: '', start, end: start }) as VarDecl | Pattern, right, body, start, end: body.end };
      }
      expectPunct(';');
      const test = !isPunct(';') ? parseExpr() : undefined;
      expectPunct(';');
      const update = !isPunct(')') ? parseExpr() : undefined;
      expectPunct(')');
      const body = parseStmt();
      return { kind: 'For', init, test, update, body, start, end: body.end };
    }

    if (isKw('while')) {
      next();
      expectPunct('(');
      const test = parseExpr();
      expectPunct(')');
      const body = parseStmt();
      return { kind: 'While', test, body, start, end: body.end };
    }

    if (isKw('do')) {
      next();
      const body = parseStmt();
      eatKw('while');
      expectPunct('(');
      const test = parseExpr();
      expectPunct(')');
      eatSemi();
      return { kind: 'DoWhile', body, test, start, end: pos > 0 ? tokens[pos - 1].end : start };
    }

    if (isKw('try')) {
      next();
      const block = parseBlock();
      let handler: CatchClause | undefined;
      if (isKw('catch')) {
        const cStart = next().start;
        let param: Pattern | undefined;
        let paramType: TypeNode | undefined;
        if (eatPunct('(')) {
          param = parsePattern();
          if (ts && eatPunct(':')) paramType = parseType();
          expectPunct(')');
        }
        const cBody = parseBlock();
        handler = { kind: 'Catch', param, paramType, body: cBody, start: cStart, end: cBody.end };
      }
      const finalizer = eatKw('finally') ? parseBlock() : undefined;
      return { kind: 'Try', block, handler, finalizer, start, end: (finalizer ?? handler ?? block).end };
    }

    if (isKw('return')) {
      const tok = next();
      const arg = !canEndStmt() ? parseExpr() : undefined;
      eatSemi();
      return { kind: 'Return', arg, start, end: arg?.end ?? tok.end };
    }

    if (isKw('throw')) {
      const tok = next();
      const arg = !canEndStmt() ? parseExpr() : ({ kind: 'Missing', start: tok.end, end: tok.end } as Expr);
      eatSemi();
      return { kind: 'Throw', arg, start, end: arg.end };
    }

    if (isKw('break') || isKw('continue')) {
      const isBreak = isKw('break');
      const tok = next();
      const label = !canEndStmt() && peek().kind === 'ident' ? parseIdent() : undefined;
      eatSemi();
      return isBreak
        ? { kind: 'Break', label, start, end: label?.end ?? tok.end }
        : { kind: 'Continue', label, start, end: label?.end ?? tok.end };
    }

    if (isKw('with')) {
      next();
      expectPunct('(');
      const object = parseExpr();
      expectPunct(')');
      const body = parseStmt();
      return { kind: 'With', object, body, start, end: body.end };
    }

    if (isKw('debugger')) {
      const tok = next();
      eatSemi();
      return { kind: 'Debugger', start, end: tok.end };
    }

    // Labeled statement: `label: stmt`
    if (peek().kind === 'ident' && isPunct(':', 1)) {
      const label = parseIdent();
      next(); // :
      const body = parseStmt();
      return { kind: 'Labeled', label, body, start, end: body.end };
    }

    // Expression statement
    const expr = parseExpr();
    eatSemi();
    return { kind: 'ExprStmt', expr, doc, start, end: expr.end };
  };

  // ---------------------------------------------------------------------------
  // Expressions
  // ---------------------------------------------------------------------------

  const parseExpr = (noIn = false): Expr => {
    const first = parseAssignExpr(noIn);
    if (!isPunct(',')) return first;
    const exprs: Expr[] = [first];
    while (eatPunct(',')) {
      exprs.push(parseAssignExpr(noIn));
    }
    return { kind: 'Sequence', exprs, start: first.start, end: exprs[exprs.length - 1].end };
  };

  /** Flat-token O(n) lookahead to check if `pos` starts an arrow function without recursive parsing. */
  const isArrowStart = (): boolean => {
    let i = pos;
    const tokAt = (idx: number): Token => tokens[Math.min(idx, tokens.length - 1)];
    if ((tokAt(i).kind === 'ident' || tokAt(i).kind === 'keyword') && tokAt(i).text === 'async' && !tokAt(i + 1).lineBreakBefore) {
      i++;
    }
    // `x =>`
    if (tokAt(i).kind === 'ident' && tokAt(i + 1).kind === 'punct' && tokAt(i + 1).text === '=>' && !tokAt(i + 1).lineBreakBefore) {
      return true;
    }
    // Optional `<T>` type params before `(...)`
    if (ts && tokAt(i).kind === 'punct' && tokAt(i).text === '<') {
      let aDepth = 1;
      let bDepth = 0;
      i++;
      while (i < tokens.length - 1 && aDepth > 0) {
        const t = tokAt(i);
        if (t.kind === 'punct') {
          if (t.text === '{' || t.text === '[' || t.text === '(') bDepth++;
          else if (t.text === '}' || t.text === ']' || t.text === ')') {
            bDepth--;
            if (bDepth < 0) return false;
          } else if (bDepth === 0) {
            if (t.text === '<') aDepth++;
            else if (t.text === '>' || t.text === '>>' || t.text === '>>>') aDepth -= t.text.length;
            else if (t.text === ';') return false;
          }
        }
        i++;
      }
      if (aDepth !== 0) return false;
    }
    // `(...)` with immediate early bailout on tokens impossible in an arrow parameter list (e.g. giant IIFEs)
    if (tokAt(i).kind !== 'punct' || tokAt(i).text !== '(') return false;
    let pDepth = 1;
    let cDepth = 0;
    i++;
    while (i < tokens.length - 1 && pDepth > 0) {
      const t = tokAt(i);
      if (t.kind === 'punct') {
        if (t.text === '(') pDepth++;
        else if (t.text === ')') pDepth--;
        else if (t.text === '{') cDepth++;
        else if (t.text === '}') { if (cDepth > 0) cDepth--; }
        else if (pDepth === 1 && cDepth === 0 && t.text === ';') return false;
      } else if (pDepth === 1 && cDepth === 0 && t.kind === 'keyword') {
        const kw = t.text;
        if (kw === 'function' || kw === 'return' || kw === 'if' || kw === 'for' || kw === 'while' || kw === 'switch' || kw === 'try' || kw === 'var' || kw === 'let' || kw === 'const') {
          return false;
        }
      }
      i++;
    }
    if (pDepth !== 0) return false;
    // `(...) =>`
    if (tokAt(i).kind === 'punct' && tokAt(i).text === '=>' && !tokAt(i).lineBreakBefore) return true;
    // `(...): ReturnType =>`
    if (ts && tokAt(i).kind === 'punct' && tokAt(i).text === ':') {
      i++;
      let bDepth = 0;
      let aDepth = 0;
      while (i < tokens.length - 1) {
        const t = tokAt(i);
        if (bDepth === 0 && aDepth === 0) {
          if (t.kind === 'punct' && t.text === '=>' && !t.lineBreakBefore) return true;
          if (t.kind === 'punct' && (t.text === ';' || t.text === '}' || t.text === ',' || t.text === ')')) return false;
          if (t.kind === 'punct' && t.text === '{' && tokAt(i - 1).text !== ':') {
            // Might be an object type `{ a: 1 } =>` or block body; allow `{` to nest
          }
        }
        if (t.kind === 'punct') {
          if (t.text === '(' || t.text === '[' || t.text === '{') bDepth++;
          else if (t.text === ')' || t.text === ']' || t.text === '}') bDepth--;
          else if (t.text === '<') aDepth++;
          else if (t.text === '>' || t.text === '>>' || t.text === '>>>') aDepth = Math.max(0, aDepth - t.text.length);
        }
        if (bDepth < 0) return false;
        i++;
      }
    }
    return false;
  };

  /** Parses an arrow function after `isArrowStart()` confirmed it. */
  const tryParseArrow = (): ArrowFunction | undefined => {
    if (!isArrowStart()) return undefined;
    const savedPos = pos;
    const savedErrLen = errors.length;
    const start = peek().start;
    let async = false;
    if (isKw('async') && !peek(1).lineBreakBefore) {
      async = true;
      next();
    }

    // Single-identifier arrow: `x => ...`
    if (peek().kind === 'ident' && isPunct('=>', 1) && !peek(1).lineBreakBefore) {
      const id = parseIdent();
      next(); // =>
      const body = isPunct('{') ? parseBlock() : parseAssignExpr();
      return {
        kind: 'ArrowFunction',
        async: async || undefined,
        params: [{ kind: 'Param', pattern: id, start: id.start, end: id.end }],
        body,
        start,
        end: body.end,
      };
    }

    // Generic or parenthesized arrow: `[<T>](...)[: Ret] => ...`
    if ((ts && isPunct('<')) || isPunct('(')) {
      const typeParams = ts && isPunct('<') ? parseTypeParams() : undefined;
      if (!isPunct('(')) {
        pos = savedPos;
        errors.length = savedErrLen;
        return undefined;
      }
      const params = parseParamList();
      const returnType = ts && eatPunct(':') ? parseType() : undefined;
      if (isPunct('=>') && !peek().lineBreakBefore && errors.length === savedErrLen) {
        next(); // =>
        const body = isPunct('{') ? parseBlock() : parseAssignExpr();
        return {
          kind: 'ArrowFunction',
          async: async || undefined,
          typeParams,
          params,
          returnType,
          body,
          start,
          end: body.end,
        };
      }
    }

    pos = savedPos;
    errors.length = savedErrLen;
    return undefined;
  };

  const parseAssignExpr = (noIn = false): Expr => {
    if (!enter()) {
      const t = peek();
      return { kind: 'Missing', start: t.start, end: t.start };
    }
    try {
      if (isKw('yield')) {
        const start = next().start;
        const delegate = !peek().lineBreakBefore && eatPunct('*');
        const arg = !canEndStmt() && !isPunct(')') && !isPunct(']') && !isPunct(',') ? parseAssignExpr(noIn) : undefined;
        return { kind: 'Yield', arg, delegate: delegate || undefined, start, end: arg?.end ?? start + 5 };
      }

      // Check arrow function before general expression parsing
      if (
        (peek().kind === 'ident' && isPunct('=>', 1)) ||
        (isKw('async') && (peek(1).kind === 'ident' || isPunct('(', 1) || (ts && isPunct('<', 1)))) ||
        isPunct('(') ||
        (ts && isPunct('<') && !jsx)
      ) {
        const arrow = tryParseArrow();
        if (arrow) return arrow;
      }

      const left = parseConditionalExpr(noIn);
      if (peek().kind === 'punct' && ASSIGN_OPS.has(peek().text)) {
        const op = next().text;
        const right = parseAssignExpr(noIn);
        return { kind: 'Assign', op, left, right, start: left.start, end: right.end } as AssignExpr;
      }
      return left;
    } finally {
      leave();
    }
  };

  const parseConditionalExpr = (noIn = false): Expr => {
    const test = parseBinaryExpr(1, noIn);
    if (!eatPunct('?')) return test;
    const consequent = parseAssignExpr(false);
    expectPunct(':');
    const alternate = parseAssignExpr(noIn);
    return { kind: 'Conditional', test, consequent, alternate, start: test.start, end: alternate.end } as ConditionalExpr;
  };

  const parseBinaryExpr = (minPrec: number, noIn: boolean): Expr => {
    let left = parseUnaryExpr();
    while (!atEof() && !tooDeep) {
      // TypeScript `expr as Type` and `expr satisfies Type`
      if (ts && !peek().lineBreakBefore && (isKw('as') || isKw('satisfies'))) {
        const isAs = next().text === 'as';
        const type = parseType();
        left = isAs
          ? { kind: 'AsExpr', expr: left, type, start: left.start, end: type.end }
          : { kind: 'SatisfiesExpr', expr: left, type, start: left.start, end: type.end };
        continue;
      }

      const tok = peek();
      if (noIn && tok.kind === 'keyword' && tok.text === 'in') break;
      const prec = tok.kind === 'punct' || tok.kind === 'keyword' ? binaryPrec(tok.text) : 0;
      if (prec < minPrec) break;

      const op = next().text;
      const nextMin = op === '**' ? prec : prec + 1;
      const right = parseBinaryExpr(nextMin, noIn);
      if (op === '&&' || op === '||' || op === '??') {
        left = { kind: 'Logical', op, left, right, start: left.start, end: right.end };
      } else {
        left = { kind: 'Binary', op, left, right, start: left.start, end: right.end } as BinaryExpr;
      }
    }
    return left;
  };

  const parseUnaryExpr = (): Expr => {
    const tok = peek();
    if (isKw('await')) {
      next();
      const arg = parseUnaryExpr();
      return { kind: 'Await', arg, start: tok.start, end: arg.end };
    }
    if (isPunct('++') || isPunct('--')) {
      const op = next().text as '++' | '--';
      const operand = parseUnaryExpr();
      return { kind: 'Update', op, prefix: true, operand, start: tok.start, end: operand.end };
    }
    if (
      isPunct('!') || isPunct('~') || isPunct('+') || isPunct('-') ||
      isKw('typeof') || isKw('void') || isKw('delete')
    ) {
      const op = next().text;
      const operand = parseUnaryExpr();
      return { kind: 'Unary', op, operand, start: tok.start, end: operand.end };
    }
    // Angle-bracket type assertion `<Type>expr` (TS without JSX)
    if (ts && !jsx && isPunct('<')) {
      const savedPos = pos;
      const savedErrLen = errors.length;
      next(); // <
      const type = parseType();
      if (eatPunct('>') && errors.length === savedErrLen) {
        const expr = parseUnaryExpr();
        return { kind: 'TypeAssertion', type, expr, start: tok.start, end: expr.end };
      }
      pos = savedPos;
      errors.length = savedErrLen;
    }

    const expr = parseLeftHandSide();
    if (!peek().lineBreakBefore && (isPunct('++') || isPunct('--'))) {
      const opTok = next();
      return { kind: 'Update', op: opTok.text as '++' | '--', prefix: false, operand: expr, start: expr.start, end: opTok.end };
    }
    return expr;
  };

  /** Flat-token lookahead so `a < b` never speculatively parses type arguments. */
  const tryParseCallTypeArgs = (): TypeNode[] | undefined => {
    if (!ts || !isPunct('<')) return undefined;
    let i = pos + 1;
    let angle = 1;
    let bracket = 0;
    while (i < tokens.length - 1 && angle > 0) {
      const t = tokens[i];
      if (t.kind === 'punct') {
        if (t.text === '(' || t.text === '[' || t.text === '{') bracket++;
        else if (t.text === ')' || t.text === ']' || t.text === '}') {
          bracket--;
          if (bracket < 0) return undefined;
        } else if (bracket === 0) {
          if (t.text === '<') angle++;
          else if (t.text === '>' || t.text === '>>' || t.text === '>>>') angle -= t.text.length;
          else if (
            t.text === ';' || t.text === '&&' || t.text === '||' || t.text === '??'
            || t.text === '==' || t.text === '!=' || t.text === '===' || t.text === '!=='
            || t.text === '<=' || t.text === '>='
          ) {
            return undefined;
          }
        }
      }
      i++;
    }
    if (angle !== 0) return undefined;
    const after = tokens[i];
    if (!after) return undefined;
    const isCallOrTemplate = (after.kind === 'punct' && after.text === '(')
      || after.kind === 'templateNoSub' || after.kind === 'templateHead';
    const isInstantiation = after.kind === 'eof'
      || after.lineBreakBefore
      || (after.kind === 'punct' && (
        after.text === ')' || after.text === ']' || after.text === '}'
        || after.text === ',' || after.text === ';' || after.text === '.' || after.text === '?.'
      ));
    if (!isCallOrTemplate && !isInstantiation) {
      return undefined;
    }
    return parseTypeArgs();
  };

  const parseCallArgs = (): { args: Expr[]; argsStart: number; end: number } => {
    const open = next(); // (
    const args: Expr[] = [];
    while (!atEof() && !isPunct(')') && !tooDeep) {
      if (eatPunct('...')) {
        const sStart = tokens[pos - 1].start;
        const arg = parseAssignExpr();
        args.push({ kind: 'Spread', arg, start: sStart, end: arg.end });
      } else {
        args.push(parseAssignExpr());
      }
      if (!eatPunct(',')) break;
    }
    const end = peek().end;
    expectPunct(')');
    return { args, argsStart: open.end, end };
  };

  const parseLeftHandSide = (): Expr => {
    let expr: Expr;
    if (isKw('new')) {
      const start = next().start;
      // `new.target`
      if (eatPunct('.')) {
        const prop = parseIdent();
        expr = {
          kind: 'Member',
          object: { kind: 'Ident', name: 'new', start, end: start + 3 },
          property: prop,
          computed: false,
          dotEnd: start + 4,
          start,
          end: prop.end,
        };
      } else {
        const callee = parseMemberNoCall();
        const typeArgs = tryParseCallTypeArgs();
        let args: Expr[] = [];
        let argsStart: number | undefined;
        let end = typeArgs ? tokens[pos - 1].end : callee.end;
        if (isPunct('(')) {
          const parsed = parseCallArgs();
          args = parsed.args;
          argsStart = parsed.argsStart;
          end = parsed.end;
        }
        expr = { kind: 'New', callee, typeArgs, args, argsStart, start, end } as NewExpr;
      }
    } else {
      expr = parsePrimaryExpr();
    }

    while (!atEof() && !tooDeep) {
      if (isPunct('.') || isPunct('?.')) {
        const opTok = next();
        const optional = opTok.text === '?.';
        if (optional && isPunct('[')) {
          next();
          const property = parseExpr();
          const end = peek().end;
          expectPunct(']');
          expr = { kind: 'Member', object: expr, property, computed: true, optional: true, dotEnd: opTok.end, start: expr.start, end } as MemberExpr;
          continue;
        }
        if (optional && isPunct('(')) {
          const { args, argsStart, end } = parseCallArgs();
          expr = { kind: 'Call', callee: expr, args, argsStart, optional: true, start: expr.start, end } as CallExpr;
          continue;
        }
        let property: Expr;
        if (peek().kind === 'privateIdent') {
          const t = next();
          property = { kind: 'PrivateIdent', name: t.text, start: t.start, end: t.end };
        } else if (peek().kind === 'ident' || peek().kind === 'keyword') {
          property = parseIdent();
        } else {
          // Incomplete member access like `foo.` while typing!
          property = { kind: 'Ident', name: '', start: opTok.end, end: opTok.end };
        }
        expr = { kind: 'Member', object: expr, property, computed: false, optional: optional || undefined, dotEnd: opTok.end, start: expr.start, end: property.end } as MemberExpr;
        continue;
      }
      if (isPunct('[')) {
        const open = next();
        const property = parseExpr();
        const end = peek().end;
        expectPunct(']');
        expr = { kind: 'Member', object: expr, property, computed: true, dotEnd: open.end, start: expr.start, end } as MemberExpr;
        continue;
      }
      if (ts && isPunct('<')) {
        const typeArgs = tryParseCallTypeArgs();
        if (typeArgs) {
          if (isPunct('(')) {
            const { args, argsStart, end } = parseCallArgs();
            expr = { kind: 'Call', callee: expr, typeArgs, args, argsStart, start: expr.start, end } as CallExpr;
            continue;
          }
          if (peek().kind === 'templateNoSub' || peek().kind === 'templateHead') {
            const quasi = parseTemplateLiteral();
            expr = { kind: 'TaggedTemplate', tag: expr, quasi, start: expr.start, end: quasi.end };
            continue;
          }
          // TS 4.7 instantiation expression `Foo<Bar>`
          continue;
        }
      }
      if (isPunct('(')) {
        const { args, argsStart, end } = parseCallArgs();
        expr = { kind: 'Call', callee: expr, args, argsStart, start: expr.start, end } as CallExpr;
        continue;
      }
      if (peek().kind === 'templateNoSub' || peek().kind === 'templateHead') {
        const quasi = parseTemplateLiteral();
        expr = { kind: 'TaggedTemplate', tag: expr, quasi, start: expr.start, end: quasi.end };
        continue;
      }
      if (ts && isPunct('!') && !peek().lineBreakBefore) {
        const bang = next();
        expr = { kind: 'NonNull', expr, start: expr.start, end: bang.end };
        continue;
      }
      break;
    }
    return expr;
  };

  /** Member chain without calls, used as the callee of `new Foo.Bar(...)`. */
  const parseMemberNoCall = (): Expr => {
    let expr = parsePrimaryExpr();
    while (!atEof() && !tooDeep) {
      if (isPunct('.')) {
        const opTok = next();
        const property = peek().kind === 'ident' || peek().kind === 'keyword'
          ? parseIdent()
          : ({ kind: 'Ident', name: '', start: opTok.end, end: opTok.end } as Ident);
        expr = { kind: 'Member', object: expr, property, computed: false, dotEnd: opTok.end, start: expr.start, end: property.end };
      } else if (isPunct('[')) {
        const open = next();
        const property = parseExpr();
        const end = peek().end;
        expectPunct(']');
        expr = { kind: 'Member', object: expr, property, computed: true, dotEnd: open.end, start: expr.start, end };
      } else {
        break;
      }
    }
    return expr;
  };

  const parseTemplateLiteral = (): Literal => {
    const head = next();
    if (head.kind === 'templateNoSub') {
      return { kind: 'Literal', type: 'template', raw: head.text, start: head.start, end: head.end };
    }
    const parts: Expr[] = [];
    let end = head.end;
    while (!atEof() && !tooDeep) {
      parts.push(parseExpr());
      const tok = peek();
      if (tok.kind === 'templateMiddle') {
        next();
      } else if (tok.kind === 'templateTail') {
        end = next().end;
        break;
      } else {
        end = tok.start;
        break;
      }
    }
    return { kind: 'Literal', type: 'template', raw: src.slice(head.start, end), parts, start: head.start, end };
  };

  const parseObjectExpr = (): ObjectExpr => {
    const start = next().start; // {
    const props: Prop[] = [];
    while (!atEof() && !isPunct('}') && !tooDeep) {
      const pStart = peek().start;
      if (eatPunct('...')) {
        const value = parseAssignExpr();
        props.push({ kind: 'Prop', propKind: 'spread', value, start: pStart, end: value.end });
      } else {
        let async = false;
        if (isKw('async') && !peek(1).lineBreakBefore && !isPunct(':', 1) && !isPunct(',', 1) && !isPunct('}', 1) && !isPunct('(', 1)) {
          async = true;
          next();
        }
        let propKind: Prop['propKind'] = 'init';
        if ((isKw('get') || isKw('set')) && !isPunct(':', 1) && !isPunct(',', 1) && !isPunct('}', 1) && !isPunct('(', 1)) {
          propKind = next().text as 'get' | 'set';
        }
        const generator = eatPunct('*');
        let computed = false;
        let key: Expr;
        if (eatPunct('[')) {
          computed = true;
          key = parseAssignExpr();
          expectPunct(']');
        } else if (peek().kind === 'string' || peek().kind === 'number') {
          const t = next();
          key = { kind: 'Literal', type: t.kind === 'string' ? 'string' : 'number', raw: t.text, start: t.start, end: t.end };
        } else {
          key = parseIdent();
        }

        if (isPunct('(') || isPunct('<')) {
          if (isPunct('<')) parseTypeParams();
          const params = parseParamList();
          const returnType = ts && eatPunct(':') ? parseType() : undefined;
          const body = parseBlock();
          props.push({
            kind: 'Prop',
            propKind: propKind === 'init' ? 'method' : propKind,
            key,
            computed: computed || undefined,
            async: async || undefined,
            generator: generator || undefined,
            params,
            returnType,
            body,
            start: pStart,
            end: body.end,
          });
        } else if (eatPunct(':')) {
          const value = parseAssignExpr();
          props.push({ kind: 'Prop', propKind: 'init', key, value, computed: computed || undefined, start: pStart, end: value.end });
        } else if (eatPunct('=')) {
          // Cover-initialized property in parenthesized destructuring assignment `({ a = 1 } = obj)`
          const def = parseAssignExpr();
          props.push({ kind: 'Prop', propKind: 'init', key, value: def, shorthand: true, start: pStart, end: def.end });
        } else {
          props.push({ kind: 'Prop', propKind: 'init', key, value: key, shorthand: true, start: pStart, end: key.end });
        }
      }
      if (!eatPunct(',')) break;
    }
    const end = peek().end;
    expectPunct('}');
    return { kind: 'Object', props, start, end };
  };

  /** Parses a JSX element `<Tag a={1}>...</Tag>` or fragment `<>...</>`. */
  const parseJsx = (): JsxElement | JsxFragment => {
    const start = next().start; // <
    if (eatPunct('>')) {
      const children = parseJsxChildren();
      // Consume `</>`
      if (isPunct('<') && isPunct('/', 1)) {
        next();
        next();
        eatPunct('>');
      }
      const end = pos > 0 ? tokens[pos - 1].end : start;
      return { kind: 'JsxFragment', children, start, end };
    }

    const parseJsxName = (): Ident => {
      const first = parseIdent();
      let name = first.name;
      let end = first.end;
      while ((isPunct('-') || isPunct(':')) && (peek(1).kind === 'ident' || peek(1).kind === 'keyword')) {
        const sep = next().text;
        const part = next();
        name += sep + part.text;
        end = part.end;
      }
      return { kind: 'Ident', name, start: first.start, end };
    };

    let tag: Expr = parseJsxName();
    while (eatPunct('.')) {
      const prop = parseJsxName();
      tag = { kind: 'Member', object: tag, property: prop, computed: false, dotEnd: prop.start, start: tag.start, end: prop.end };
    }
    // Optional TS generic type arguments on JSX component `<Table<User> />`
    if (ts && isPunct('<')) {
      parseTypeArgs();
    }

    const attrs: JsxAttr[] = [];
    while (!atEof() && !isPunct('>') && !(isPunct('/') && isPunct('>', 1)) && !tooDeep) {
      const aStart = peek().start;
      if (eatPunct('{')) {
        eatPunct('...');
        const value = parseAssignExpr();
        const aEnd = peek().end;
        expectPunct('}');
        attrs.push({ kind: 'JsxAttr', value, spread: true, start: aStart, end: aEnd });
      } else if (peek().kind === 'ident' || peek().kind === 'keyword') {
        const name = parseJsxName();
        let value: Expr | undefined;
        if (eatPunct('=')) {
          if (peek().kind === 'string') {
            const s = next();
            value = { kind: 'Literal', type: 'string', raw: s.text, start: s.start, end: s.end };
          } else if (eatPunct('{')) {
            value = parseExpr();
            expectPunct('}');
          } else if (isPunct('<')) {
            value = parseJsx();
          }
        }
        attrs.push({ kind: 'JsxAttr', name, value, start: aStart, end: value?.end ?? name.end });
      } else {
        next();
      }
    }

    if (eatPunct('/')) {
      const end = peek().end;
      expectPunct('>');
      return { kind: 'JsxElement', tag, attrs, children: [], selfClosing: true, start, end };
    }

    expectPunct('>');
    const children = parseJsxChildren();
    // Closing tag `</Tag>`
    if (isPunct('<') && isPunct('/', 1)) {
      next();
      next();
      while (!atEof() && !isPunct('>')) next();
      eatPunct('>');
    }
    const end = pos > 0 ? tokens[pos - 1].end : start;
    return { kind: 'JsxElement', tag, attrs, children, selfClosing: false, start, end };
  };

  const parseJsxChildren = (): Expr[] => {
    const children: Expr[] = [];
    while (!atEof() && !tooDeep) {
      if (isPunct('<') && isPunct('/', 1)) {
        break;
      }
      if (isPunct('<')) {
        children.push(parseJsx());
      } else if (eatPunct('{')) {
        if (!isPunct('}')) {
          children.push(parseExpr());
        }
        expectPunct('}');
      } else {
        // Plain JSX text tokens: skip cleanly until `{` or `<`.
        next();
      }
    }
    return children;
  };

  const parsePrimaryExpr = (): Expr => {
    const tok = peek();

    if (isKw('function') || (isKw('async') && isKw('function', 1) && !peek(1).lineBreakBefore)) {
      const start = tok.start;
      const async = isKw('async');
      if (async) next();
      next(); // function
      const generator = eatPunct('*');
      const name = !isPunct('(') && !isPunct('<') ? parseIdent() : undefined;
      const typeParams = parseTypeParams();
      const params = parseParamList();
      const returnType = ts && eatPunct(':') ? parseType() : undefined;
      const body = parseBlock();
      return {
        kind: 'FunctionExpr',
        name,
        async: async || undefined,
        generator: generator || undefined,
        typeParams,
        params,
        returnType,
        body,
        start,
        end: body.end,
      } as FunctionExpr;
    }
    if (tok.kind === 'ident') {
      next();
      return { kind: 'Ident', name: tok.text, start: tok.start, end: tok.end };
    }
    if (tok.kind === 'privateIdent') {
      next();
      return { kind: 'PrivateIdent', name: tok.text, start: tok.start, end: tok.end } as PrivateIdent;
    }
    if (tok.kind === 'number' || tok.kind === 'bigint' || tok.kind === 'string' || tok.kind === 'regex') {
      next();
      return { kind: 'Literal', type: tok.kind, raw: tok.text, start: tok.start, end: tok.end };
    }
    if (tok.kind === 'templateNoSub' || tok.kind === 'templateHead') {
      return parseTemplateLiteral();
    }
    if (isKw('true') || isKw('false')) {
      next();
      return { kind: 'Literal', type: 'boolean', raw: tok.text, start: tok.start, end: tok.end };
    }
    if (isKw('null')) {
      next();
      return { kind: 'Literal', type: 'null', raw: tok.text, start: tok.start, end: tok.end };
    }
    if (isKw('this')) {
      next();
      return { kind: 'This', start: tok.start, end: tok.end };
    }
    if (isKw('super')) {
      next();
      return { kind: 'Super', start: tok.start, end: tok.end };
    }
    if (isKw('import')) {
      next();
      return { kind: 'Ident', name: 'import', start: tok.start, end: tok.end };
    }
    if (isPunct('(')) {
      const start = next().start;
      const inner = parseExpr();
      const end = peek().end;
      expectPunct(')');
      inner.paren = true;
      inner.start = start;
      inner.end = end;
      return inner;
    }
    if (isPunct('[')) {
      const start = next().start;
      const items: (Expr | null)[] = [];
      while (!atEof() && !isPunct(']') && !tooDeep) {
        if (isPunct(',')) {
          items.push(null);
          next();
          continue;
        }
        if (eatPunct('...')) {
          const sStart = tokens[pos - 1].start;
          const arg = parseAssignExpr();
          items.push({ kind: 'Spread', arg, start: sStart, end: arg.end });
        } else {
          items.push(parseAssignExpr());
        }
        if (!eatPunct(',')) break;
      }
      const end = peek().end;
      expectPunct(']');
      return { kind: 'Array', items, start, end } as ArrayExpr;
    }
    if (isPunct('{')) {
      return parseObjectExpr();
    }
    if (isKw('class')) {
      const decl = parseClassDecl(false, false, []);
      return {
        kind: 'ClassExpr',
        name: decl.name,
        typeParams: decl.typeParams,
        superClass: decl.superClass,
        superTypeArgs: decl.superTypeArgs,
        implements: decl.implements,
        members: decl.members,
        start: decl.start,
        end: decl.end,
      } as ClassExpr;
    }
    if (jsx && isPunct('<')) {
      return parseJsx();
    }

    error(`Unexpected token '${tok.text || 'EOF'}'`);
    if (!atEof() && !isPunct(')') && !isPunct('}') && !isPunct(']') && !isPunct(';')) {
      next();
    }
    return { kind: 'Missing', start: tok.start, end: tok.start };
  };

  // Top-level program
  const body: Stmt[] = [];
  while (!atEof() && !tooDeep) {
    const before = pos;
    body.push(parseStmt());
    if (pos === before) {
      next();
    }
  }

  return {
    program: { kind: 'Program', body, start: 0, end: src.length },
    tokens,
    comments,
    errors,
    tooDeep: tooDeep || undefined,
  };
}
