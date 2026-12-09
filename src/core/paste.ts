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
  for (const t of tokens) {
    if (t.kind === 'ident') usedIdents.add(t.text);
  }
  if (usedIdents.size === 0) return [];

  const alreadyInTarget = new Set<string>([
    ...toDoc.info.imports.map((i) => i.local),
    ...toDoc.info.symbols.map((s) => s.name),
  ]);

  const toAdd: string[] = [];
  for (const name of usedIdents) {
    if (alreadyInTarget.has(name)) continue;
    // Check if `fromDoc` imported `name`
    const imp = fromDoc.info.imports.find((i) => i.local === name);
    if (imp) {
      const targetFiles = service.index.resolveModule(fromDoc.info, imp.specifier);
      const spec = targetFiles[0] && !targetFiles[0].isDts
        ? relativeImportSpecifier(toDoc.info.relPath, targetFiles[0].relPath)
        : imp.specifier;
      if (imp.imported === 'default') {
        toAdd.push(`import ${imp.local} from '${spec}';`);
      } else if (imp.imported === '*') {
        toAdd.push(`import * as ${imp.local} from '${spec}';`);
      } else if (imp.imported !== imp.local) {
        toAdd.push(`import { ${imp.imported} as ${imp.local} } from '${spec}';`);
      } else {
        toAdd.push(`import { ${imp.local} } from '${spec}';`);
      }
      continue;
    }
    // Or `fromDoc` itself exported `name`
    const exported = fromDoc.info.symbols.find((s) => s.name === name && s.exported);
    if (exported) {
      const spec = relativeImportSpecifier(toDoc.info.relPath, fromDoc.info.relPath);
      toAdd.push(
        exported.isDefaultExport
          ? `import ${exported.name} from '${spec}';`
          : `import { ${exported.name} } from '${spec}';`,
      );
    }
  }

  if (toAdd.length === 0) return [];
  const insertAt = importInsertOffset(toDoc);
  return [{ start: insertAt, end: insertAt, text: `${toAdd.join('\n')}\n` }];
}
