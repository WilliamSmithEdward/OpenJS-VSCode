/**
 * Computes workspace import specifier updates when a JS/TS file is moved or
 * renamed. Pure core module with zero `vscode` imports.
 */
import type { CoreEdit } from './actions';
import { relativeImportSpecifier, type Doc } from './service';
import { normalizeModulePath, resolveSpecifierCandidates, type TsConfig } from './tsconfig';

export function moveImportEdits(
  doc: Doc,
  oldRelPath: string,
  newRelPath: string,
  tsconfig?: TsConfig,
): CoreEdit[] {
  const oldKey = normalizeModulePath(oldRelPath);
  const edits: CoreEdit[] = [];
  const seen = new Set<number>();

  for (const imp of doc.info.imports) {
    if (seen.has(imp.specifierStart)) continue;
    const candidates = resolveSpecifierCandidates(doc.info.relPath, imp.specifier, tsconfig);
    if (candidates.includes(oldKey)) {
      seen.add(imp.specifierStart);
      const quote = doc.src[imp.specifierStart] === '"' ? '"' : "'";
      const nextSpec = relativeImportSpecifier(doc.info.relPath, newRelPath);
      edits.push({
        start: imp.specifierStart,
        end: imp.specifierEnd,
        text: `${quote}${nextSpec}${quote}`,
      });
    }
  }
  return edits;
}
