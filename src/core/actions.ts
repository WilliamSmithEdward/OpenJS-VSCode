/**
 * Quick fixes, source actions, and refactorings for JavaScript & TypeScript.
 *
 * Pure core module: returns character-offset `TextEdit`s without `vscode` imports.
 */
import { pathAt, walk, type ArrowFunction, type BinaryExpr, type ClassDecl, type EnumDecl, type Expr, type FieldDef, type FunctionDecl, type FunctionExpr, type IfStmt, type ImportDecl, type InterfaceDecl, type MethodDef, type NamespaceDecl, type Span, type TypeAliasDecl, type VarDecl, type WhileStmt } from './ast';
import { isPureExpr, type Problem } from './checks';
import { relativeImportSpecifier, type Doc, type Service } from './service';

export interface CoreEdit {
  start: number;
  end: number;
  text: string;
}

export interface CoreAction {
  title: string;
  kind: 'quickfix' | 'refactor' | 'source.organizeImports' | 'source.fixAll';
  edits: CoreEdit[];
  isPreferred?: boolean;
}

/** Finds the byte offset right after the last top-level import statement. */
export function importInsertOffset(doc: Doc): number {
  let offset = 0;
  for (const stmt of doc.program.body) {
    if (stmt.kind === 'ImportDecl') {
      const nl = doc.src.indexOf('\n', stmt.end);
      offset = nl >= 0 ? nl + 1 : doc.src.length;
    } else if (offset > 0) {
      break;
    }
  }
  return offset;
}

/** Sorts top-level import declarations (external packages first, then relative) and drops unused ones. */
export function organizeImports(doc: Doc, unusedNames?: ReadonlySet<string>): CoreEdit[] {
  const imports: ImportDecl[] = [];
  for (const stmt of doc.program.body) {
    if (stmt.kind === 'ImportDecl') imports.push(stmt);
    else if (imports.length > 0) break;
  }
  if (imports.length === 0) return [];

  const blockStart = imports[0].start;
  const lastEnd = imports[imports.length - 1].end;
  const nl = doc.src.indexOf('\n', lastEnd);
  const blockEnd = nl >= 0 ? nl + 1 : doc.src.length;

  const kept: { spec: string; line: string }[] = [];
  for (const imp of imports) {
    const spec = imp.source.raw.replace(/^['"]|['"]$/g, '');
    if (unusedNames && imp.specifiers.length > 0) {
      const usedSpecs = imp.specifiers.filter((s) => !unusedNames.has(s.local.name));
      if (usedSpecs.length === 0) continue;
      if (usedSpecs.length < imp.specifiers.length) {
        const defaults = usedSpecs.filter((s) => s.specKind === 'default').map((s) => s.local.name);
        const ns = usedSpecs.filter((s) => s.specKind === 'namespace').map((s) => `* as ${s.local.name}`);
        const named = usedSpecs
          .filter((s) => s.specKind === 'named')
          .map((s) => {
            const tp = s.isType ? 'type ' : '';
            return s.imported && s.imported.name !== s.local.name
              ? `${tp}${s.imported.name} as ${s.local.name}`
              : `${tp}${s.local.name}`;
          });
        const parts = [...defaults, ...ns, ...(named.length ? [`{ ${named.join(', ')} }`] : [])];
        const typePrefix = imp.isType ? 'type ' : '';
        kept.push({ spec, line: `import ${typePrefix}${parts.join(', ')} from ${imp.source.raw};` });
        continue;
      }
    }
    kept.push({ spec, line: doc.src.slice(imp.start, imp.end).trim() });
  }

  // Sort: bare/node packages alphabetically, then relative imports alphabetically
  kept.sort((a, b) => {
    const aRel = a.spec.startsWith('.') ? 1 : 0;
    const bRel = b.spec.startsWith('.') ? 1 : 0;
    if (aRel !== bRel) return aRel - bRel;
    return a.spec.localeCompare(b.spec);
  });

  const replacement = kept.length > 0 ? `${kept.map((k) => k.line).join('\n')}\n` : '';
  const original = doc.src.slice(blockStart, blockEnd);
  if (replacement === original) return [];
  return [{ start: blockStart, end: blockEnd, text: replacement }];
}

/**
 * Expands a deletion span to whole line(s) only when nothing else shares the
 * opening or closing line; otherwise returns the exact span so sibling code on
 * the same line is never corrupted.
 */
function safeDeleteRange(src: string, start: number, end: number): Span {
  let adjEnd = end;
  if (adjEnd < src.length && src[adjEnd] === ';' && src[adjEnd - 1] !== ';') {
    adjEnd++;
  }
  const lineStart = start > 0 ? src.lastIndexOf('\n', start - 1) + 1 : 0;
  const rawLineEnd = src.indexOf('\n', adjEnd);
  const lineEnd = rawLineEnd >= 0 ? rawLineEnd : src.length;
  if (/^[ \t]*$/.test(src.slice(lineStart, start)) && /^[ \t\r]*$/.test(src.slice(adjEnd, lineEnd))) {
    return { start: lineStart, end: rawLineEnd >= 0 ? rawLineEnd + 1 : lineEnd };
  }
  return { start, end: adjEnd };
}

/** Computes quick fixes and refactorings for a selection range. */
export function codeActions(doc: Doc, range: Span, problems: readonly Problem[], service: Service): CoreAction[] {
  const out: CoreAction[] = [];

  // 1. Quick fixes for diagnostics intersecting `range`
  const overlapping = problems.filter((p) => p.start <= range.end && p.end >= range.start);
  for (const p of overlapping) {
    if (p.code === 'unused-import') {
      const unused = new Set(problems.filter((x) => x.code === 'unused-import').map((x) => doc.src.slice(x.start, x.end)));
      const edits = organizeImports(doc, unused);
      if (edits.length > 0) {
        out.push({ title: 'Remove unused imports', kind: 'quickfix', edits, isPreferred: true });
      }
    }
    if (p.code === 'unused-variable') {
      const name = doc.src.slice(p.start, p.end);
      if (name && !name.startsWith('_')) {
        out.push({
          title: `Prefix '${name}' with '_'`,
          kind: 'quickfix',
          edits: [{ start: p.start, end: p.end, text: `_${name}` }],
          isPreferred: true,
        });
      }
      const pPath = pathAt(doc.program, p.start);
      const decl = [...pPath].reverse().find((n): n is VarDecl => n.kind === 'VarDecl' && n.decls.length === 1);
      const declIdx = decl ? pPath.indexOf(decl) : -1;
      const declParent = declIdx > 0 ? pPath[declIdx - 1] : undefined;
      const isStmtLevel = !declParent || declParent.kind === 'Block' || declParent.kind === 'Program' || declParent.kind === 'SwitchCase';
      if (decl && isStmtLevel && decl.decls[0].id.kind === 'Ident' && isPureExpr(decl.decls[0].init)) {
        const del = safeDeleteRange(doc.src, decl.start, decl.end);
        out.push({
          title: `Remove unused variable '${name}'`,
          kind: 'quickfix',
          edits: [{ start: del.start, end: del.end, text: '' }],
        });
      }
    }
    if (p.code === 'unused-declaration') {
      const name = doc.src.slice(p.start, p.end);
      if (name && !name.startsWith('_')) {
        out.push({
          title: `Prefix '${name}' with '_'`,
          kind: 'quickfix',
          edits: [{ start: p.start, end: p.end, text: `_${name}` }],
        });
      }
      const pPath = pathAt(doc.program, p.start);
      const decl = [...pPath].reverse().find(
        (n): n is FunctionDecl | ClassDecl | InterfaceDecl | TypeAliasDecl | EnumDecl | NamespaceDecl =>
          n.kind === 'FunctionDecl'
          || n.kind === 'ClassDecl'
          || n.kind === 'InterfaceDecl'
          || n.kind === 'TypeAliasDecl'
          || n.kind === 'EnumDecl'
          || n.kind === 'NamespaceDecl',
      );
      if (decl) {
        const del = safeDeleteRange(doc.src, decl.start, decl.end);
        out.push({
          title: `Remove unused declaration '${name}'`,
          kind: 'quickfix',
          edits: [{ start: del.start, end: del.end, text: '' }],
          isPreferred: true,
        });
      }
    }
    if (p.code === 'unused-private-member') {
      const name = doc.src.slice(p.start, p.end);
      const pPath = pathAt(doc.program, p.start);
      const member = [...pPath].reverse().find(
        (n): n is FieldDef | MethodDef => n.kind === 'FieldDef' || n.kind === 'MethodDef',
      );
      if (member && (member.kind === 'MethodDef' ? member.methodKind !== 'constructor' : isPureExpr(member.init))) {
        const del = safeDeleteRange(doc.src, member.start, member.end);
        out.push({
          title: `Remove unused private member '${name}'`,
          kind: 'quickfix',
          edits: [{ start: del.start, end: del.end, text: '' }],
          isPreferred: true,
        });
      }
    }
    if (p.code === 'unreachable') {
      const pPath = pathAt(doc.program, p.start);
      const constIf = [...pPath].reverse().find(
        (n): n is IfStmt =>
          n.kind === 'If'
          && n.test.kind === 'Literal'
          && n.test.type === 'boolean'
          && ((n.test.raw === 'false' && n.consequent.start === p.start && n.consequent.end === p.end)
            || (n.test.raw === 'true' && n.alternate?.start === p.start && n.alternate.end === p.end)),
      );
      const constWhile = !constIf
        ? [...pPath].reverse().find(
            (n): n is WhileStmt =>
              n.kind === 'While'
              && n.test.kind === 'Literal'
              && n.test.type === 'boolean'
              && n.test.raw === 'false'
              && n.body.start === p.start
              && n.body.end === p.end,
          )
        : undefined;

      if (constIf) {
        const idx = pPath.indexOf(constIf);
        const parent = idx > 0 ? pPath[idx - 1] : undefined;
        if (constIf.test.kind === 'Literal' && constIf.test.raw === 'false') {
          if (constIf.alternate) {
            out.push({
              title: 'Remove unreachable branch',
              kind: 'quickfix',
              edits: [{ start: constIf.start, end: constIf.end, text: doc.src.slice(constIf.alternate.start, constIf.alternate.end) }],
              isPreferred: true,
            });
          } else if (parent?.kind === 'If' && parent.alternate === constIf) {
            out.push({
              title: 'Remove unreachable branch',
              kind: 'quickfix',
              edits: [{ start: parent.consequent.end, end: constIf.end, text: '' }],
              isPreferred: true,
            });
          } else if (!parent || parent.kind === 'Block' || parent.kind === 'Program' || parent.kind === 'SwitchCase') {
            const del = safeDeleteRange(doc.src, constIf.start, constIf.end);
            out.push({
              title: 'Remove unreachable code',
              kind: 'quickfix',
              edits: [{ start: del.start, end: del.end, text: '' }],
              isPreferred: true,
            });
          }
        } else if (constIf.alternate) {
          out.push({
            title: 'Remove unreachable branch',
            kind: 'quickfix',
            edits: [{ start: constIf.start, end: constIf.end, text: doc.src.slice(constIf.consequent.start, constIf.consequent.end) }],
            isPreferred: true,
          });
        }
      } else if (constWhile) {
        const idx = pPath.indexOf(constWhile);
        const parent = idx > 0 ? pPath[idx - 1] : undefined;
        if (!parent || parent.kind === 'Block' || parent.kind === 'Program' || parent.kind === 'SwitchCase') {
          const del = safeDeleteRange(doc.src, constWhile.start, constWhile.end);
          out.push({
            title: 'Remove unreachable code',
            kind: 'quickfix',
            edits: [{ start: del.start, end: del.end, text: '' }],
            isPreferred: true,
          });
        }
      } else {
        const del = safeDeleteRange(doc.src, p.start, p.end);
        out.push({
          title: 'Remove unreachable code',
          kind: 'quickfix',
          edits: [{ start: del.start, end: del.end, text: '' }],
          isPreferred: true,
        });
      }
    }
    // Ignore diagnostic on line
    const lineStart = doc.src.lastIndexOf('\n', p.start) + 1;
    const indent = /^\s*/.exec(doc.src.slice(lineStart))?.[0] ?? '';
    out.push({
      title: `Ignore '${p.code}' on this line`,
      kind: 'quickfix',
      edits: [{ start: lineStart, end: lineStart, text: `${indent}// openjs-ignore-next-line ${p.code}\n` }],
    });
  }

  // 2. Auto-import quick fix for unresolved identifier under caret
  const path = pathAt(doc.program, range.start);
  const leaf = path[path.length - 1];

  // 2a. Quick fix: Add `async` modifier when `await` is used inside a non-async function
  if (path.some((n) => n.kind === 'Await')) {
    const enclosingFn = [...path].reverse().find(
      (n): n is FunctionDecl | FunctionExpr | ArrowFunction | MethodDef =>
        n.kind === 'FunctionDecl' || n.kind === 'FunctionExpr' || n.kind === 'ArrowFunction' || n.kind === 'MethodDef',
    );
    if (enclosingFn && !enclosingFn.async) {
      let insertAt: number | undefined;
      if (enclosingFn.kind === 'MethodDef') {
        if (enclosingFn.methodKind === 'method') insertAt = enclosingFn.name.start;
      } else {
        insertAt = enclosingFn.start;
      }
      if (insertAt !== undefined) {
        out.push({
          title: "Add 'async' modifier",
          kind: 'quickfix',
          edits: [{ start: insertAt, end: insertAt, text: 'async ' }],
          isPreferred: true,
        });
      }
    }
  }
  if (leaf?.kind === 'Ident' && leaf.name && !service.resolve(doc, leaf.start)) {
    const candidates = service.index.exportedByName(leaf.name).filter((s) => s.uri !== doc.uri);
    const insertAt = importInsertOffset(doc);
    for (const sym of candidates.slice(0, 5)) {
      const targetFile = service.index.files.get(sym.uri);
      if (!targetFile) continue;
      const spec = targetFile.isDts && targetFile.moduleKey
        ? targetFile.moduleKey
        : relativeImportSpecifier(doc.info.relPath, targetFile.relPath);
      const stmt = sym.isDefaultExport
        ? `import ${sym.name} from '${spec}';\n`
        : `import { ${sym.name} } from '${spec}';\n`;
      out.push({
        title: `Import '${sym.name}' from '${spec}'`,
        kind: 'quickfix',
        edits: [{ start: insertAt, end: insertAt, text: stmt }],
        isPreferred: candidates.length === 1,
      });
    }
  }

  // 3. Refactor: Generate JSDoc comment for enclosing function
  const fnNode = [...path].reverse().find((n): n is FunctionDecl => n.kind === 'FunctionDecl');
  if (fnNode && !fnNode.doc && range.start <= fnNode.start + 40) {
    const lineStart = doc.src.lastIndexOf('\n', fnNode.start) + 1;
    const indent = /^\s*/.exec(doc.src.slice(lineStart))?.[0] ?? '';
    const paramLines = fnNode.params
      .map((p) => (p.pattern.kind === 'Ident' ? `${indent} * @param ${p.pattern.name} ` : ''))
      .filter(Boolean);
    const retLine = fnNode.returnType && fnNode.returnType.text !== 'void' ? [`${indent} * @returns `] : [];
    const block = [`${indent}/**`, `${indent} * `, ...paramLines, ...retLine, `${indent} */\n`].join('\n');
    out.push({
      title: 'Generate JSDoc comment',
      kind: 'refactor',
      edits: [{ start: lineStart, end: lineStart, text: block }],
    });
  }

  // 3b. Refactor: Add explicit return type annotation in TypeScript files
  const fnOrMethod = [...path].reverse().find(
    (n): n is FunctionDecl | MethodDef => (n.kind === 'FunctionDecl' || n.kind === 'MethodDef') && !n.returnType && Boolean(n.body),
  );
  if (doc.isTs && fnOrMethod && fnOrMethod.body && range.start <= fnOrMethod.body.start) {
    const retTypes = new Set<string>();
    walk(fnOrMethod.body, (inner) => {
      if (inner !== fnOrMethod.body && (inner.kind === 'FunctionDecl' || inner.kind === 'FunctionExpr' || inner.kind === 'ArrowFunction' || inner.kind === 'MethodDef')) {
        return false;
      }
      if (inner.kind === 'Return' && inner.arg) {
        const t = service.inferExprType(doc, inner.arg, pathAt(doc.program, inner.start));
        if (t) retTypes.add(t);
      }
    });
    if (retTypes.size > 0) {
      const union = [...retTypes].join(' | ');
      const finalType = fnOrMethod.async ? `Promise<${union}>` : union;
      let parenEnd = fnOrMethod.body.start;
      while (parenEnd > fnOrMethod.start && doc.src[parenEnd - 1] !== ')') parenEnd--;
      if (parenEnd > fnOrMethod.start) {
        out.push({
          title: `Add explicit return type ': ${finalType}'`,
          kind: 'refactor',
          edits: [{ start: parenEnd, end: parenEnd, text: `: ${finalType}` }],
        });
      }
    }
  }

  // 4. Refactor: Generate constructor from class fields
  const clsNode = [...path].reverse().find((n): n is ClassDecl => n.kind === 'ClassDecl');
  if (clsNode && !clsNode.members.some((m) => m.kind === 'MethodDef' && m.methodKind === 'constructor')) {
    const fields = clsNode.members.filter((m): m is FieldDef => m.kind === 'FieldDef' && m.name.kind === 'Ident');
    if (fields.length > 0) {
      const firstMember = clsNode.members[0];
      const lineStart = doc.src.lastIndexOf('\n', firstMember.start) + 1;
      const indent = /^\s*/.exec(doc.src.slice(lineStart))?.[0] ?? '  ';
      const params = fields.map((f) => {
        const name = f.name.kind === 'Ident' ? f.name.name : 'arg';
        const type = f.kind === 'FieldDef' && f.type ? `: ${f.type.text}` : '';
        return `${name}${type}`;
      }).join(', ');
      const body = fields.map((f) => {
        const name = f.name.kind === 'Ident' ? f.name.name : 'arg';
        return `${indent}  this.${name} = ${name};`;
      }).join('\n');
      const ctor = `${indent}constructor(${params}) {\n${body}\n${indent}}\n\n`;
      out.push({
        title: 'Generate constructor from fields',
        kind: 'refactor',
        edits: [{ start: lineStart, end: lineStart, text: ctor }],
      });
    }
  }

  // 4b. Refactor: Implement missing interface members on `class Foo implements Bar`
  if (clsNode?.implements?.length) {
    const existing = new Set(
      clsNode.members
        .map((m) => ('name' in m && m.name.kind === 'Ident' ? m.name.name : undefined))
        .filter((n): n is string => Boolean(n)),
    );
    const missingStubs: string[] = [];
    for (const im of clsNode.implements) {
      const ifaceName = im.names[0]?.name ?? im.text.replace(/<.*$/, '').trim();
      const iface = service.index.findType(ifaceName);
      if (!iface) continue;
      for (const m of service.index.membersOf(iface)) {
        if (existing.has(m.name)) continue;
        existing.add(m.name);
        if (m.kind === 'method') {
          const ps = (m.params ?? []).map((p) => `${p.rest ? '...' : ''}${p.name}${p.optional ? '?' : ''}${p.type ? `: ${p.type}` : ''}`).join(', ');
          const ret = m.type ? `: ${m.type}` : '';
          missingStubs.push(`  ${m.name}(${ps})${ret} {\n    throw new Error('Method not implemented.');\n  }`);
        } else {
          const t = m.type ? `: ${m.type}` : '';
          missingStubs.push(`  ${m.name}${t};`);
        }
      }
    }
    if (missingStubs.length > 0) {
      const insertAt = Math.max(clsNode.start, clsNode.end - 1);
      out.push({
        title: `Implement ${missingStubs.length} missing interface member${missingStubs.length === 1 ? '' : 's'}`,
        kind: 'quickfix',
        edits: [{ start: insertAt, end: insertAt, text: `\n${missingStubs.join('\n\n')}\n` }],
      });
    }
  }

  // 4c. Refactor: Inline single-use local `const x = expr;`
  const varDecl = [...path].reverse().find((n): n is VarDecl => n.kind === 'VarDecl' && n.declKind === 'const' && n.decls.length === 1);
  if (varDecl) {
    const d = varDecl.decls[0];
    if (d.id.kind === 'Ident' && d.id.name && d.init && range.start >= d.id.start && range.start <= d.id.end) {
      const varName = d.id.name;
      const scope = [...path].reverse().find((n) => n.kind === 'Block' || n.kind === 'Program');
      if (scope) {
        const uses: Span[] = [];
        walk(scope, (n) => {
          if (n.kind === 'Ident' && n.name === varName && n.start !== d.id.start) {
            uses.push({ start: n.start, end: n.end });
          }
        });
        if (uses.length === 1) {
          const initText = doc.src.slice(d.init.start, d.init.end);
          const stmtLineStart = doc.src.lastIndexOf('\n', varDecl.start) + 1;
          const stmtLineEnd = doc.src.indexOf('\n', varDecl.end);
          const delEnd = stmtLineEnd >= 0 ? stmtLineEnd + 1 : doc.src.length;
          out.push({
            title: `Inline constant '${varName}'`,
            kind: 'refactor',
            edits: [
              { start: stmtLineStart, end: delEnd, text: '' },
              { start: uses[0].start, end: uses[0].end, text: initText },
            ],
          });
        }
      }
    }
  }

  // 4d. Refactor: Convert `var` to `const` or `let`
  const legacyVar = [...path].reverse().find((n): n is VarDecl => n.kind === 'VarDecl' && n.declKind === 'var');
  if (legacyVar && doc.src.slice(legacyVar.start, legacyVar.start + 3) === 'var') {
    const names = new Set<string>();
    for (const d of legacyVar.decls) {
      if (d.id.kind === 'Ident' && d.id.name) names.add(d.id.name);
    }
    const scope = [...path].reverse().find((n) => n.kind === 'Block' || n.kind === 'Program');
    let reassigned = legacyVar.decls.some((d) => !d.init);
    if (!reassigned && scope && names.size > 0) {
      walk(scope, (n) => {
        if (n.kind === 'Assign' && n.left.kind === 'Ident' && names.has(n.left.name)) reassigned = true;
        if (n.kind === 'Update' && n.operand.kind === 'Ident' && names.has(n.operand.name)) reassigned = true;
      });
    }
    const target = reassigned ? 'let' : 'const';
    out.push({
      title: `Convert 'var' to '${target}'`,
      kind: 'refactor',
      edits: [{ start: legacyVar.start, end: legacyVar.start + 3, text: target }],
    });
  }

  // 4e. Refactor: Convert string `+` concatenation to template literal
  let topPlus: BinaryExpr | undefined;
  for (let i = path.length - 1; i >= 0; i--) {
    const n = path[i];
    if (n.kind === 'Binary' && n.op === '+') topPlus = n;
    else if (topPlus) break;
  }
  if (topPlus) {
    const parts: Expr[] = [];
    const flatten = (e: Expr): void => {
      if (e.kind === 'Binary' && e.op === '+') {
        flatten(e.left);
        flatten(e.right);
      } else {
        parts.push(e);
      }
    };
    flatten(topPlus);
    const hasString = parts.some((p) => p.kind === 'Literal' && p.type === 'string');
    const hasExpr = parts.some((p) => !(p.kind === 'Literal' && p.type === 'string'));
    if (hasString && hasExpr) {
      const tpl = parts
        .map((p) => {
          if (p.kind === 'Literal' && p.type === 'string') {
            const inner = p.raw.slice(1, -1);
            let escaped = '';
            for (let j = 0; j < inner.length; j++) {
              const ch = inner[j];
              if (ch === '\\' && j + 1 < inner.length) {
                const next = inner[j + 1];
                if (next === "'" || next === '"') {
                  escaped += next;
                } else {
                  escaped += ch + next;
                }
                j++;
              } else if (ch === '\\') {
                escaped += '\\\\';
              } else if (ch === '`') {
                escaped += '\\`';
              } else if (ch === '$' && inner[j + 1] === '{') {
                escaped += '\\${';
                j++;
              } else {
                escaped += ch;
              }
            }
            return escaped;
          }
          return `\${${doc.src.slice(p.start, p.end)}}`;
        })
        .join('');
      out.push({
        title: 'Convert to template literal',
        kind: 'refactor',
        edits: [{ start: topPlus.start, end: topPlus.end, text: `\`${tpl}\`` }],
      });
    }
  }

  // 4f. Refactor: Arrow function block body <-> concise expression body
  const arrow = [...path].reverse().find((n): n is ArrowFunction => n.kind === 'ArrowFunction');
  if (arrow) {
    if (arrow.body.kind !== 'Block') {
      const exprText = doc.src.slice(arrow.body.start, arrow.body.end);
      out.push({
        title: 'Convert to block body',
        kind: 'refactor',
        edits: [{ start: arrow.body.start, end: arrow.body.end, text: `{ return ${exprText}; }` }],
      });
    } else if (arrow.body.body.length === 1 && arrow.body.body[0].kind === 'Return' && arrow.body.body[0].arg) {
      const arg = arrow.body.body[0].arg;
      const argText = doc.src.slice(arg.start, arg.end);
      const concise = arg.kind === 'Object' ? `(${argText})` : argText;
      out.push({
        title: 'Convert to concise expression body',
        kind: 'refactor',
        edits: [{ start: arrow.body.start, end: arrow.body.end, text: concise }],
      });
    }
  }

  // 4g. Quick fix / Refactor: Convert loose equality (`==` / `!=`) to strict (`===` / `!==`)
  const looseEq = [...path].reverse().find((n): n is BinaryExpr => n.kind === 'Binary' && (n.op === '==' || n.op === '!='));
  if (looseEq) {
    const strictOp = looseEq.op === '==' ? '===' : '!==';
    const opIdx = doc.src.indexOf(looseEq.op, looseEq.left.end);
    if (opIdx >= 0 && opIdx < looseEq.right.start) {
      out.push({
        title: `Convert '${looseEq.op}' to '${strictOp}'`,
        kind: 'quickfix',
        edits: [{ start: opIdx, end: opIdx + 2, text: strictOp }],
      });
    }
  }

  // 4h. Refactor: Flip `if (cond) { A } else { B }` branches
  const ifNode = [...path].reverse().find((n): n is IfStmt => n.kind === 'If' && Boolean(n.alternate) && n.alternate!.kind === 'Block');
  if (ifNode && ifNode.alternate && range.start <= ifNode.consequent.start) {
    const invertTest = (e: Expr): string => {
      if (e.kind === 'Unary' && e.op === '!') {
        return doc.src.slice(e.operand.start, e.operand.end);
      }
      if (e.kind === 'Binary') {
        const flipped: Record<string, string> = {
          '===': '!==', '!==': '===', '==': '!=', '!=': '==',
          '<': '>=', '<=': '>', '>': '<=', '>=': '<',
        };
        if (flipped[e.op]) {
          return `${doc.src.slice(e.left.start, e.left.end)} ${flipped[e.op]} ${doc.src.slice(e.right.start, e.right.end)}`;
        }
      }
      const raw = doc.src.slice(e.start, e.end);
      return e.kind === 'Ident' || e.kind === 'Call' || e.kind === 'Member' ? `!${raw}` : `!(${raw})`;
    };
    const inverted = invertTest(ifNode.test);
    const consText = doc.src.slice(ifNode.consequent.start, ifNode.consequent.end);
    const altText = doc.src.slice(ifNode.alternate.start, ifNode.alternate.end);
    out.push({
      title: "Flip 'if' / 'else' branches",
      kind: 'refactor',
      edits: [
        { start: ifNode.test.start, end: ifNode.test.end, text: inverted },
        { start: ifNode.consequent.start, end: ifNode.consequent.end, text: altText },
        { start: ifNode.alternate.start, end: ifNode.alternate.end, text: consText },
      ],
    });
    // Simplify `if (cond) { return true; } else { return false; }` -> `return Boolean(cond);` / `return cond;`
    const boolReturn = (blk: typeof ifNode.consequent): boolean | undefined => {
      if (blk.kind !== 'Block' || blk.body.length !== 1 || blk.body[0].kind !== 'Return') return undefined;
      const arg = blk.body[0].arg;
      if (arg?.kind === 'Literal' && arg.type === 'boolean') return arg.raw === 'true';
      return undefined;
    };
    const cBool = boolReturn(ifNode.consequent);
    const aBool = boolReturn(ifNode.alternate);
    if (cBool !== undefined && aBool !== undefined && cBool !== aBool) {
      const expr = cBool ? doc.src.slice(ifNode.test.start, ifNode.test.end) : inverted;
      out.push({
        title: 'Simplify boolean return',
        kind: 'refactor',
        edits: [{ start: ifNode.start, end: ifNode.end, text: `return ${expr};` }],
      });
    }
  }

  // 5. Refactor: Extract selected expression to `const` variable / Wrap selection in `try / catch`
  if (range.end > range.start) {
    const selected = doc.src.slice(range.start, range.end).trim();
    if (selected.length > 0 && !selected.includes('\n') && !selected.includes(';')) {
      const lineStart = doc.src.lastIndexOf('\n', range.start) + 1;
      const indent = /^\s*/.exec(doc.src.slice(lineStart))?.[0] ?? '';
      out.push({
        title: 'Extract to constant',
        kind: 'refactor',
        edits: [
          { start: lineStart, end: lineStart, text: `${indent}const extracted = ${selected};\n` },
          { start: range.start, end: range.end, text: 'extracted' },
        ],
      });
    }
    if (selected.length > 0 && (selected.includes(';') || selected.includes('\n'))) {
      const lineStart = doc.src.lastIndexOf('\n', range.start) + 1;
      const indent = /^\s*/.exec(doc.src.slice(lineStart))?.[0] ?? '';
      const body = selected.split('\n').map((l) => `${indent}  ${l.trimStart()}`).join('\n');
      out.push({
        title: 'Wrap in try / catch',
        kind: 'refactor',
        edits: [{ start: range.start, end: range.end, text: `try {\n${body}\n${indent}} catch (error) {\n${indent}  \n${indent}}` }],
      });
    }
  }

  return out;
}

export function fixAll(doc: Doc, problems: readonly Problem[]): CoreEdit[] {
  const unused = new Set(problems.filter((x) => x.code === 'unused-import').map((x) => doc.src.slice(x.start, x.end)));
  return unused.size > 0 ? organizeImports(doc, unused) : [];
}
