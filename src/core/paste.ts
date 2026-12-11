/**
 * Computes missing `import` lines needed when pasting JS/TS code from one file
 * into another. Pure core logic with zero `vscode` imports.
 */
import { importInsertOffset, type CoreEdit } from './actions';
import { lex } from './lexer';
import { relativeImportSpecifier, type Doc, type Service } from './service';

export function pasteImportEdits(fromDoc: Doc, copiedText: string, toDoc: Doc, service: Service): CoreEdit[] {
  if (fromDoc.uri === toDoc.uri) return [];
  const { tokens } = lex(copiedText);
  const usedIdents = new Set<string>();
  for (let idx = 0; idx < tokens.length; idx++) {
    const t = tokens[idx];
    if (t.kind !== 'ident') continue;
    const prev = idx > 0 ? tokens[idx - 1] : undefined;
    const next = idx + 1 < tokens.length ? tokens[idx + 1] : undefined;
    if (prev?.kind === 'punct' && (prev.text === '.' || prev.text === '?.')) continue;
    if (
      next?.kind === 'punct' && next.text === ':' &&
      prev?.kind === 'punct' && (prev.text === '{' || prev.text === ',')
    ) {
      continue;
    }
    usedIdents.add(t.text);
  }
  if (usedIdents.size === 0) return [];

  const alreadyInTarget = new Set<string>([
    ...toDoc.info.imports.map((i) => i.local),
    ...toDoc.info.symbols.map((s) => s.name),
  ]);

  const toAdd: string[] = [];
  const groupedNamed = new Map<string, string[]>();
  const addNamed = (spec: string, item: string): void => {
    const list = groupedNamed.get(spec);
    if (list) {
      if (!list.includes(item)) list.push(item);
    } else {
      groupedNamed.set(spec, [item]);
    }
  };

  for (const name of usedIdents) {
    if (alreadyInTarget.has(name)) continue;
    // Check if `fromDoc` imported `name`
    const imp = fromDoc.info.imports.find((i) => i.local === name);
    if (imp) {
      const targetFiles = service.index.resolveModule(fromDoc.info, imp.specifier);
      const spec = targetFiles[0] && !targetFiles[0].isDts
        ? relativeImportSpecifier(toDoc.info.relPath, targetFiles[0].relPath)
        : imp.specifier;
      const typePrefix = imp.isType ? 'type ' : '';
      if (imp.imported === 'default') {
        toAdd.push(`import ${typePrefix}${imp.local} from '${spec}';`);
      } else if (imp.imported === '*') {
        toAdd.push(`import * as ${imp.local} from '${spec}';`);
      } else if (imp.imported !== imp.local) {
        addNamed(spec, `${typePrefix}${imp.imported} as ${imp.local}`);
      } else {
        addNamed(spec, `${typePrefix}${imp.local}`);
      }
      continue;
    }
    // Or `fromDoc` itself exported `name`
    const exported = fromDoc.info.symbols.find((s) => s.name === name && s.exported);
    if (exported) {
      const spec = relativeImportSpecifier(toDoc.info.relPath, fromDoc.info.relPath);
      if (exported.isDefaultExport) {
        toAdd.push(`import ${exported.name} from '${spec}';`);
      } else {
        const typePrefix = (exported.kind === 'interface' || exported.kind === 'typeAlias') ? 'type ' : '';
        addNamed(spec, `${typePrefix}${exported.name}`);
      }
    }
  }

  for (const [spec, names] of groupedNamed) {
    toAdd.push(`import { ${names.join(', ')} } from '${spec}';`);
  }

  if (toAdd.length === 0) return [];
  const insertAt = importInsertOffset(toDoc);
  return [{ start: insertAt, end: insertAt, text: `${toAdd.join('\n')}\n` }];
}
