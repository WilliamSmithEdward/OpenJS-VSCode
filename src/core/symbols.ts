/**
 * Single-file symbol, import, export, and framework-key extraction for JS/TS.
 */
import {
  walk,
  type ClassDecl, type EnumDecl, type Expr, type FunctionDecl, type InterfaceDecl,
  type Param, type Pattern, type Program, type Stmt, type TypeAliasDecl, type TypeMember,
  type VarDecl,
} from './ast';
import { extractFrameworkKeys } from './frameworks';
import { parseJsDoc, type DocNotes } from './jsdoc';

export type SymKind =
  | 'module'
  | 'class'
  | 'interface'
  | 'typeAlias'
  | 'enum'
  | 'enumMember'
  | 'namespace'
  | 'function'
  | 'method'
  | 'property'
  | 'variable'
  | 'constant';

export interface ParamInfo {
  name: string;
  type?: string;
  optional?: boolean;
  rest?: boolean;
  hasDefault?: boolean;
}

export interface Sym {
  kind: SymKind;
  name: string;
  fqn: string;
  uri: string;
  start: number;
  end: number;
  nameStart: number;
  nameEnd: number;
  type?: string;
  params?: ParamInfo[];
  typeParams?: string[];
  bases?: string[];
  members?: Sym[];
  modifiers?: string[];
  async?: boolean;
  exported?: boolean;
  isDefaultExport?: boolean;
  /** True when exported only via a separate `export { ... }` / `export default id` clause. */
  exportClauseOnly?: boolean;
  deprecated?: boolean;
  summary?: string;
  notes?: DocNotes;
  /** Parent class/interface/enum FQN for members. */
  container?: string;
}

export interface ImportBinding {
  local: string;
  imported: string; // '*' for namespace, 'default' for default import
  specifier: string;
  isType?: boolean;
  isRequire?: boolean;
  start: number;
  end: number;
  specifierStart: number;
  specifierEnd: number;
}

export interface ModuleRef {
  specifier: string;
  kind: 'side-effect' | 'dynamic' | 'require';
  start: number;
  end: number;
}

export interface ExportBinding {
  exported: string;
  local: string;
  specifier?: string; // present for re-exports
  isType?: boolean;
  start: number;
  end: number;
}

export type FrameworkKeyKind = 'route' | 'event' | 'env';

export interface FrameworkKeyUse {
  kind: FrameworkKeyKind;
  name: string;
  declares: boolean;
  start: number;
  end: number;
  detail?: string;
}

export interface FileInfo {
  uri: string;
  relPath: string;
  moduleKey: string;
  isDts: boolean;
  symbols: Sym[];
  imports: ImportBinding[];
  exports: ExportBinding[];
  moduleRefs?: ModuleRef[];
  keys: FrameworkKeyUse[];
}

function unquote(raw: string): string {
  return raw.length >= 2 && (raw[0] === "'" || raw[0] === '"' || raw[0] === '`')
    ? raw.slice(1, -1)
    : raw;
}

function exprName(expr: Expr): string | undefined {
  if (expr.kind === 'Ident') return expr.name;
  if (expr.kind === 'PrivateIdent') return expr.name;
  if (expr.kind === 'Literal' && expr.type === 'string') return unquote(expr.raw);
  if (expr.kind === 'Member' && !expr.computed) {
    const left = exprName(expr.object);
    const right = exprName(expr.property);
    return left && right ? `${left}.${right}` : undefined;
  }
  return undefined;
}

function paramInfoOf(params: readonly Param[], docNotes?: DocNotes): ParamInfo[] {
  return params.map((p) => {
    const name = p.pattern.kind === 'Ident' ? p.pattern.name : '{...}';
    return {
      name,
      type: p.type?.text ?? docNotes?.paramTypes[name],
      optional: p.optional || p.default !== undefined || undefined,
      rest: p.rest,
      hasDefault: p.default !== undefined || undefined,
    };
  });
}

function inferLiteralType(expr: Expr | undefined): string | undefined {
  if (!expr) return undefined;
  switch (expr.kind) {
    case 'Literal':
      if (expr.type === 'number') return 'number';
      if (expr.type === 'bigint') return 'bigint';
      if (expr.type === 'string' || expr.type === 'template') return 'string';
      if (expr.type === 'boolean') return 'boolean';
      if (expr.type === 'null') return 'null';
      if (expr.type === 'regex') return 'RegExp';
      return undefined;
    case 'Array':
      if (expr.items.length > 0 && expr.items[0]) {
        const elem = inferLiteralType(expr.items[0]);
        if (elem) return `${elem}[]`;
      }
      return 'unknown[]';
    case 'Unary':
      if (expr.op === '-' || expr.op === '+' || expr.op === '~') return 'number';
      if (expr.op === '!') return 'boolean';
      if (expr.op === 'typeof') return 'string';
      return undefined;
    case 'New':
      return exprName(expr.callee);
    case 'AsExpr':
    case 'SatisfiesExpr':
      return expr.type.text === 'const' ? inferLiteralType(expr.expr) : expr.type.text;
    case 'ArrowFunction':
    case 'FunctionExpr': {
      const ps = paramInfoOf(expr.params).map((p) => `${p.rest ? '...' : ''}${p.name}${p.optional ? '?' : ''}${p.type ? `: ${p.type}` : ''}`).join(', ');
      return `(${ps}) => ${expr.returnType?.text ?? 'void'}`;
    }
    default:
      return undefined;
  }
}

function collectPatternIdents(pat: Pattern, out: { name: string; start: number; end: number }[]): void {
  switch (pat.kind) {
    case 'Ident':
      if (pat.name) out.push({ name: pat.name, start: pat.start, end: pat.end });
      return;
    case 'AssignPattern':
      collectPatternIdents(pat.left, out);
      return;
    case 'RestPattern':
      collectPatternIdents(pat.arg, out);
      return;
    case 'ArrayPattern':
      for (const item of pat.items) if (item) collectPatternIdents(item, out);
      return;
    case 'ObjectPattern':
      for (const prop of pat.props) collectPatternIdents(prop.value, out);
      return;
    case 'Member':
      return;
  }
}

function typeMembersToSyms(members: readonly TypeMember[], uri: string, containerFqn: string): Sym[] {
  const out: Sym[] = [];
  for (const m of members) {
    if (!m.name?.name) continue;
    const notes = parseJsDoc(m.doc);
    const kind: SymKind = m.memberKind === 'method' ? 'method' : 'property';
    out.push({
      kind,
      name: m.name.name,
      fqn: `${containerFqn}.${m.name.name}`,
      uri,
      start: m.start,
      end: m.end,
      nameStart: m.name.start,
      nameEnd: m.name.end,
      type: m.memberKind === 'method' ? m.returnType?.text : m.type?.text,
      params: m.params ? paramInfoOf(m.params, notes) : undefined,
      modifiers: m.readonly ? ['readonly'] : undefined,
      deprecated: notes?.deprecated ? true : undefined,
      summary: notes?.summary,
      notes,
      container: containerFqn,
    });
  }
  return out;
}

export function analyze(uri: string, relPath: string, moduleKey: string, program: Program, isDts = false): FileInfo {
  const symbols: Sym[] = [];
  const imports: ImportBinding[] = [];
  const exports: ExportBinding[] = [];
  const moduleRefs: ModuleRef[] = [];
  const capturedRequireStarts = new Set<number>();
  const keys: FrameworkKeyUse[] = isDts ? [] : extractFrameworkKeys(program);

  const qual = (prefix: string, name: string): string => (prefix ? `${prefix}.${name}` : name);

  const addClass = (decl: ClassDecl, prefix: string, exported: boolean, isDefault: boolean, doc?: string): void => {
    const name = decl.name?.name ?? (isDefault ? 'default' : '');
    if (!name) return;
    const fqn = !decl.name && isDefault ? `${moduleKey || uri}:default` : qual(prefix, name);
    const notes = parseJsDoc(doc ?? decl.doc);
    const bases: string[] = [];
    if (decl.superClass) {
      const base = exprName(decl.superClass);
      if (base) bases.push(base);
    }
    if (decl.implements) {
      for (const im of decl.implements) {
        const baseName = im.names[0]?.name ?? im.text.replace(/<.*$/, '').trim();
        if (baseName) bases.push(baseName);
      }
    }
    const members: Sym[] = [];
    for (const m of decl.members) {
      if (m.kind === 'MethodDef') {
        const mName = exprName(m.name);
        if (!mName) continue;
        const mNotes = parseJsDoc(m.doc);
        const mSym: Sym = {
          kind: m.methodKind === 'get' || m.methodKind === 'set' ? 'property' : 'method',
          name: mName,
          fqn: `${fqn}.${mName}`,
          uri,
          start: m.start,
          end: m.end,
          nameStart: m.name.start,
          nameEnd: m.name.end,
          type: m.returnType?.text ?? mNotes?.returnType,
          params: paramInfoOf(m.params, mNotes),
          typeParams: m.typeParams?.map((tp) => tp.name.name),
          modifiers: m.modifiers.length ? m.modifiers : undefined,
          async: m.async,
          deprecated: mNotes?.deprecated ? true : undefined,
          summary: mNotes?.summary,
          notes: mNotes,
          container: fqn,
        };
        members.push(mSym);
        // TypeScript parameter properties in constructors (`constructor(public readonly id: string)`)
        if (m.methodKind === 'constructor') {
          for (const p of m.params) {
            if (p.modifiers?.length && p.pattern.kind === 'Ident') {
              members.push({
                kind: 'property',
                name: p.pattern.name,
                fqn: `${fqn}.${p.pattern.name}`,
                uri,
                start: p.start,
                end: p.end,
                nameStart: p.pattern.start,
                nameEnd: p.pattern.end,
                type: p.type?.text,
                modifiers: p.modifiers,
                container: fqn,
              });
            }
          }
        }
      } else if (m.kind === 'FieldDef') {
        const fName = exprName(m.name);
        if (!fName) continue;
        const fNotes = parseJsDoc(m.doc);
        members.push({
          kind: 'property',
          name: fName,
          fqn: `${fqn}.${fName}`,
          uri,
          start: m.start,
          end: m.end,
          nameStart: m.name.start,
          nameEnd: m.name.end,
          type: m.type?.text ?? fNotes?.type ?? inferLiteralType(m.init),
          modifiers: m.modifiers.length ? m.modifiers : undefined,
          deprecated: fNotes?.deprecated ? true : undefined,
          summary: fNotes?.summary,
          notes: fNotes,
          container: fqn,
        });

        // Synthesize Stimulus controller target & value properties (`static targets = [...]`, `static values = {...}`)
        if (m.modifiers.includes('static') && bases.includes('Controller')) {
          const cap = (s: string): string => (s ? s[0].toUpperCase() + s.slice(1) : s);
          const addSynthetic = (propName: string, propType: string, summary: string): void => {
            members.push({
              kind: 'property',
              name: propName,
              fqn: `${fqn}.${propName}`,
              uri,
              start: m.start,
              end: m.end,
              nameStart: m.start,
              nameEnd: m.start,
              type: propType,
              modifiers: ['readonly'],
              summary,
              container: fqn,
            });
          };
          if (fName === 'targets' && m.init?.kind === 'Array') {
            for (const item of m.init.items) {
              if (item?.kind === 'Literal' && item.type === 'string') {
                const t = unquote(item.raw);
                if (!t) continue;
                addSynthetic(`${t}Target`, 'HTMLElement', `The first Stimulus "${t}" target element.`);
                addSynthetic(`${t}Targets`, 'HTMLElement[]', `All Stimulus "${t}" target elements.`);
                addSynthetic(`has${cap(t)}Target`, 'boolean', `Whether a Stimulus "${t}" target element exists.`);
              }
            }
          } else if (fName === 'values' && m.init?.kind === 'Object') {
            const typeMap: Record<string, string> = {
              String: 'string',
              Number: 'number',
              Boolean: 'boolean',
              Array: 'unknown[]',
              Object: 'Record<string, unknown>',
            };
            for (const prop of m.init.props) {
              if (prop.kind !== 'Prop' || !prop.key) continue;
              const vName = exprName(prop.key);
              if (!vName) continue;
              let valType = 'unknown';
              if (prop.value?.kind === 'Ident' && typeMap[prop.value.name]) {
                valType = typeMap[prop.value.name];
              } else if (prop.value?.kind === 'Object') {
                const tp = prop.value.props.find((p) => p.kind === 'Prop' && p.key && exprName(p.key) === 'type');
                if (tp?.kind === 'Prop' && tp.value?.kind === 'Ident' && typeMap[tp.value.name]) {
                  valType = typeMap[tp.value.name];
                }
              }
              addSynthetic(`${vName}Value`, valType, `Stimulus "${vName}" value property.`);
              addSynthetic(`has${cap(vName)}Value`, 'boolean', `Whether the Stimulus "${vName}" value attribute is present.`);
            }
          } else if (fName === 'classes' && m.init?.kind === 'Array') {
            for (const item of m.init.items) {
              if (item?.kind === 'Literal' && item.type === 'string') {
                const c = unquote(item.raw);
                if (!c) continue;
                addSynthetic(`${c}Class`, 'string', `The Stimulus "${c}" CSS class name.`);
                addSynthetic(`${c}Classes`, 'string[]', `All Stimulus "${c}" CSS class names.`);
                addSynthetic(`has${cap(c)}Class`, 'boolean', `Whether the Stimulus "${c}" CSS class attribute is present.`);
              }
            }
          }
        }
      }
    }
    if (bases.includes('Controller') && !members.some((m) => m.name === 'element')) {
      members.push({
        kind: 'property',
        name: 'element',
        fqn: `${fqn}.element`,
        uri,
        start: decl.start,
        end: decl.end,
        nameStart: decl.start,
        nameEnd: decl.start,
        type: 'HTMLElement',
        modifiers: ['readonly'],
        summary: 'The DOM element to which this Stimulus controller is attached.',
        container: fqn,
      });
    }
    symbols.push({
      kind: 'class',
      name,
      fqn,
      uri,
      start: decl.start,
      end: decl.end,
      nameStart: decl.name?.start ?? decl.start,
      nameEnd: decl.name?.end ?? decl.start + 5,
      typeParams: decl.typeParams?.map((tp) => tp.name.name),
      bases: bases.length ? bases : undefined,
      members,
      modifiers: decl.abstract ? ['abstract'] : undefined,
      exported: exported || undefined,
      isDefaultExport: isDefault || undefined,
      deprecated: notes?.deprecated ? true : undefined,
      summary: notes?.summary,
      notes,
    });
  };

  const addFunction = (decl: FunctionDecl, prefix: string, exported: boolean, isDefault: boolean, doc?: string): void => {
    const name = decl.name?.name ?? (isDefault ? 'default' : '');
    if (!name) return;
    const notes = parseJsDoc(doc ?? decl.doc);
    symbols.push({
      kind: 'function',
      name,
      fqn: qual(prefix, name),
      uri,
      start: decl.start,
      end: decl.end,
      nameStart: decl.name?.start ?? decl.start,
      nameEnd: decl.name?.end ?? decl.start + 8,
      type: decl.returnType?.text ?? notes?.returnType,
      params: paramInfoOf(decl.params, notes),
      typeParams: decl.typeParams?.map((tp) => tp.name.name),
      async: decl.async,
      exported: exported || undefined,
      isDefaultExport: isDefault || undefined,
      deprecated: notes?.deprecated ? true : undefined,
      summary: notes?.summary,
      notes,
    });
  };

  const addInterface = (decl: InterfaceDecl, prefix: string, exported: boolean, doc?: string): void => {
    const name = decl.name.name;
    if (!name) return;
    const fqn = qual(prefix, name);
    const notes = parseJsDoc(doc ?? decl.doc);
    const bases = decl.extends.map((e) => e.names[0]?.name ?? e.text.replace(/<.*$/, '').trim()).filter(Boolean);
    symbols.push({
      kind: 'interface',
      name,
      fqn,
      uri,
      start: decl.start,
      end: decl.end,
      nameStart: decl.name.start,
      nameEnd: decl.name.end,
      typeParams: decl.typeParams?.map((tp) => tp.name.name),
      bases: bases.length ? bases : undefined,
      members: typeMembersToSyms(decl.members, uri, fqn),
      exported: exported || undefined,
      deprecated: notes?.deprecated ? true : undefined,
      summary: notes?.summary,
      notes,
    });
  };

  const addTypeAlias = (decl: TypeAliasDecl, prefix: string, exported: boolean, doc?: string): void => {
    const name = decl.name.name;
    if (!name) return;
    const fqn = qual(prefix, name);
    const notes = parseJsDoc(doc ?? decl.doc);
    symbols.push({
      kind: 'typeAlias',
      name,
      fqn,
      uri,
      start: decl.start,
      end: decl.end,
      nameStart: decl.name.start,
      nameEnd: decl.name.end,
      type: decl.type.text,
      typeParams: decl.typeParams?.map((tp) => tp.name.name),
      members: decl.type.members ? typeMembersToSyms(decl.type.members, uri, fqn) : undefined,
      exported: exported || undefined,
      deprecated: notes?.deprecated ? true : undefined,
      summary: notes?.summary,
      notes,
    });
  };

  const addEnum = (decl: EnumDecl, prefix: string, exported: boolean, doc?: string): void => {
    const name = decl.name.name;
    if (!name) return;
    const fqn = qual(prefix, name);
    const notes = parseJsDoc(doc ?? decl.doc);
    const members: Sym[] = decl.members.map((m) => {
      const mName = m.name.kind === 'Ident' ? m.name.name : unquote(m.name.raw);
      return {
        kind: 'enumMember',
        name: mName,
        fqn: `${fqn}.${mName}`,
        uri,
        start: m.start,
        end: m.end,
        nameStart: m.name.start,
        nameEnd: m.name.end,
        type: inferLiteralType(m.init) ?? fqn,
        container: fqn,
      };
    });
    symbols.push({
      kind: 'enum',
      name,
      fqn,
      uri,
      start: decl.start,
      end: decl.end,
      nameStart: decl.name.start,
      nameEnd: decl.name.end,
      members,
      modifiers: decl.const ? ['const'] : undefined,
      exported: exported || undefined,
      deprecated: notes?.deprecated ? true : undefined,
      summary: notes?.summary,
      notes,
    });
  };

  const addVarDecl = (decl: VarDecl, prefix: string, exported: boolean, doc?: string): void => {
    const notes = parseJsDoc(doc ?? decl.doc);
    for (const d of decl.decls) {
      // CommonJS `const foo = require('./bar')` or `const { a, b } = require('./bar')`
      if (d.init?.kind === 'Call' && d.init.callee.kind === 'Ident' && d.init.callee.name === 'require' && d.init.args[0]?.kind === 'Literal' && d.init.args[0].type === 'string') {
        const spec = unquote(d.init.args[0].raw);
        const specStart = d.init.args[0].start;
        const specEnd = d.init.args[0].end;
        if (d.id.kind === 'Ident') {
          capturedRequireStarts.add(specStart);
          imports.push({ local: d.id.name, imported: 'default', specifier: spec, isRequire: true, start: d.id.start, end: d.id.end, specifierStart: specStart, specifierEnd: specEnd });
        } else if (d.id.kind === 'ObjectPattern') {
          capturedRequireStarts.add(specStart);
          for (const p of d.id.props) {
            if (p.key?.kind === 'Ident' && p.value.kind === 'Ident') {
              imports.push({ local: p.value.name, imported: p.key.name, specifier: spec, isRequire: true, start: p.value.start, end: p.value.end, specifierStart: specStart, specifierEnd: specEnd });
            }
          }
        }
      }

      const idents: { name: string; start: number; end: number }[] = [];
      collectPatternIdents(d.id, idents);
      for (const id of idents) {
        const isFn = d.init?.kind === 'ArrowFunction' || d.init?.kind === 'FunctionExpr';
        const kind: SymKind = isFn ? 'function' : decl.declKind === 'const' ? 'constant' : 'variable';
        const fnParams = isFn && (d.init?.kind === 'ArrowFunction' || d.init?.kind === 'FunctionExpr')
          ? paramInfoOf(d.init.params, notes)
          : undefined;
        const fnRet = isFn && (d.init?.kind === 'ArrowFunction' || d.init?.kind === 'FunctionExpr')
          ? d.init.returnType?.text ?? notes?.returnType
          : undefined;
        const fqn = qual(prefix, id.name);
        // Extract object-literal properties on constants/variables (e.g. `const CONFIG = { PORT: 3000 } as const`)
        // so `CONFIG.PORT` and `{ PORT: 3000 }` get hover, completion, and Go to Definition across files.
        let objMembers: Sym[] | undefined;
        let unwrappedInit = d.init;
        while (unwrappedInit && (unwrappedInit.kind === 'AsExpr' || unwrappedInit.kind === 'SatisfiesExpr')) {
          unwrappedInit = unwrappedInit.expr;
        }
        if (d.id.kind === 'Ident' && unwrappedInit?.kind === 'Object' && unwrappedInit.props.length > 0 && unwrappedInit.props.length <= 200) {
          objMembers = [];
          for (const prop of unwrappedInit.props) {
            if (prop.kind !== 'Prop' || !prop.key || prop.computed) continue;
            const pName = exprName(prop.key);
            if (!pName) continue;
            const isPropFn = prop.propKind === 'method' || prop.value?.kind === 'ArrowFunction' || prop.value?.kind === 'FunctionExpr';
            objMembers.push({
              kind: isPropFn ? 'method' : 'property',
              name: pName,
              fqn: `${fqn}.${pName}`,
              uri,
              start: prop.start,
              end: prop.end,
              nameStart: prop.key.start,
              nameEnd: prop.key.end,
              type: prop.returnType?.text ?? inferLiteralType(prop.value),
              params: prop.params ? paramInfoOf(prop.params) : undefined,
              modifiers: decl.declKind === 'const' ? ['readonly'] : undefined,
              container: fqn,
            });
          }
          if (objMembers.length === 0) objMembers = undefined;
        }
        symbols.push({
          kind,
          name: id.name,
          fqn,
          uri,
          start: d.start,
          end: d.end,
          nameStart: id.start,
          nameEnd: id.end,
          type: isFn ? fnRet : (d.type?.text ?? notes?.type ?? inferLiteralType(d.init)),
          params: fnParams,
          members: objMembers,
          async: isFn && (d.init?.kind === 'ArrowFunction' || d.init?.kind === 'FunctionExpr') ? d.init.async : undefined,
          modifiers: decl.declKind === 'const' ? ['readonly'] : undefined,
          exported: exported || undefined,
          deprecated: notes?.deprecated ? true : undefined,
          summary: notes?.summary,
          notes,
        });
      }
    }
  };

  const visitTopStmt = (stmt: Stmt, prefix: string, exported = false, doc?: string): void => {
    switch (stmt.kind) {
      case 'ImportDecl': {
        const spec = unquote(stmt.source.raw);
        if (stmt.specifiers.length === 0) {
          if (spec) {
            moduleRefs.push({
              specifier: spec,
              kind: 'side-effect',
              start: stmt.source.start,
              end: stmt.source.end,
            });
          }
          return;
        }
        for (const s of stmt.specifiers) {
          imports.push({
            local: s.local.name,
            imported: s.specKind === 'default' ? 'default' : s.specKind === 'namespace' ? '*' : (s.imported?.name ?? s.local.name),
            specifier: spec,
            isType: stmt.isType || s.isType,
            start: s.local.start,
            end: s.local.end,
            specifierStart: stmt.source.start,
            specifierEnd: stmt.source.end,
          });
        }
        return;
      }
      case 'ExportDecl': {
        if (stmt.exportKind === 'decl' && stmt.decl && 'kind' in stmt.decl) {
          visitTopStmt(stmt.decl as Stmt, prefix, true, stmt.doc ?? doc);
        } else if (stmt.exportKind === 'default' && stmt.decl) {
          const d = stmt.decl;
          if (d.kind === 'FunctionDecl') addFunction(d, prefix, true, true, stmt.doc ?? doc);
          else if (d.kind === 'ClassDecl') addClass(d, prefix, true, true, stmt.doc ?? doc);
          else if (d.kind === 'Ident') {
            exports.push({ exported: 'default', local: d.name, start: d.start, end: d.end });
          }
        } else if (stmt.exportKind === 'named' && stmt.specifiers) {
          const spec = stmt.source ? unquote(stmt.source.raw) : undefined;
          for (const s of stmt.specifiers) {
            exports.push({
              exported: s.exported.name,
              local: s.local.name,
              specifier: spec,
              isType: stmt.isType || s.isType,
              start: s.exported.start,
              end: s.exported.end,
            });
          }
        } else if (stmt.exportKind === 'all' && stmt.source) {
          exports.push({
            exported: stmt.namespaceAlias?.name ?? '*',
            local: '*',
            specifier: unquote(stmt.source.raw),
            isType: stmt.isType,
            start: stmt.start,
            end: stmt.end,
          });
        }
        return;
      }
      case 'FunctionDecl':
        addFunction(stmt, prefix, exported, false, doc);
        return;
      case 'ClassDecl':
        addClass(stmt, prefix, exported, false, doc);
        return;
      case 'InterfaceDecl':
        addInterface(stmt, prefix, exported, doc);
        return;
      case 'TypeAliasDecl':
        addTypeAlias(stmt, prefix, exported, doc);
        return;
      case 'EnumDecl':
        addEnum(stmt, prefix, exported, doc);
        return;
      case 'VarDecl':
        addVarDecl(stmt, prefix, exported, doc);
        return;
      case 'NamespaceDecl': {
        const nsName = stmt.name.kind === 'Ident' ? stmt.name.name : unquote(stmt.name.raw);
        const fqn = qual(prefix, nsName);
        const nsNotes = parseJsDoc(doc ?? stmt.doc);
        if (nsName && nsName !== 'global') {
          symbols.push({
            kind: 'namespace',
            name: nsName,
            fqn,
            uri,
            start: stmt.start,
            end: stmt.end,
            nameStart: stmt.name.start,
            nameEnd: stmt.name.end,
            exported: exported || undefined,
            deprecated: nsNotes?.deprecated ? true : undefined,
            summary: nsNotes?.summary,
            notes: nsNotes,
          });
        }
        const nextPrefix = nsName === 'global' ? '' : fqn;
        if (stmt.body) {
          for (const inner of stmt.body) visitTopStmt(inner, nextPrefix, false);
        }
        return;
      }
      default:
        return;
    }
  };

  for (const stmt of program.body) {
    visitTopStmt(stmt, moduleKey);
  }

  // Mark explicitly re-exported local symbols as exported
  if (exports.length > 0) {
    const localExportNames = new Set(exports.filter((e) => !e.specifier).map((e) => e.local));
    for (const sym of symbols) {
      if (localExportNames.has(sym.name)) {
        if (!sym.exported) {
          sym.exported = true;
          sym.exportClauseOnly = true;
        }
      }
    }
  }

  // Capture dynamic `import('...')` and standalone `require('...')` calls anywhere in the file
  if (!isDts) {
    walk(program, (node) => {
      if (
        node.kind === 'Call'
        && node.callee.kind === 'Ident'
        && (node.callee.name === 'import' || node.callee.name === 'require')
        && node.args[0]?.kind === 'Literal'
        && node.args[0].type === 'string'
      ) {
        const arg = node.args[0];
        if (node.callee.name === 'require' && capturedRequireStarts.has(arg.start)) return;
        const spec = unquote(arg.raw);
        if (!spec) return;
        moduleRefs.push({
          specifier: spec,
          kind: node.callee.name === 'import' ? 'dynamic' : 'require',
          start: arg.start,
          end: arg.end,
        });
      }
    });
  }

  return { uri, relPath, moduleKey, isDts, symbols, imports, exports, ...(moduleRefs.length > 0 ? { moduleRefs } : {}), keys };
}
