/**
 * Computes workspace import specifier updates when a JS/TS file is moved or
 * renamed (covering static imports, re-exports, dynamic `import()`, and the
 * moved file's own relative specifiers). Pure core module with zero `vscode` imports.
 */
import type { CoreEdit } from './actions';
import { importLinks } from './ranges';
import { relativeImportSpecifier, type Doc } from './service';
import { normalizeModulePath, resolveSpecifierCandidates, type TsConfig } from './tsconfig';

const EXPLICIT_EXT_RE = /(\.[cm]?[jt]sx?)$/i;

function withPreservedExt(nextSpec: string, originalSpec: string): string {
  const extMatch = EXPLICIT_EXT_RE.exec(originalSpec);
  if (!extMatch) return nextSpec;
  const ext = extMatch[1];
  if (nextSpec.endsWith(ext)) return nextSpec;
  if (/\/index\.[cm]?[jt]sx?$/i.test(originalSpec) && !nextSpec.endsWith('/index')) {
    return `${nextSpec}/index${ext}`;
  }
  return `${nextSpec}${ext}`;
}

export function moveImportEdits(
  doc: Doc,
  oldRelPath: string,
  newRelPath: string,
  tsconfig?: TsConfig,
): CoreEdit[] {
  const oldKey = normalizeModulePath(oldRelPath);
  const newKey = normalizeModulePath(newRelPath);
  const docKey = normalizeModulePath(doc.info.relPath);
  const isMovedFile = docKey === oldKey || docKey === newKey;
  const edits: CoreEdit[] = [];

  for (const link of importLinks(doc)) {
    const quoteStart = Math.max(0, link.start - 1);
    const quoteEnd = Math.min(doc.src.length, link.end + 1);
    const quote = doc.src[quoteStart] === '"' ? '"' : "'";
    if (isMovedFile) {
      if (!link.specifier.startsWith('.')) continue;
      const targetKey = resolveSpecifierCandidates(oldRelPath, link.specifier, tsconfig)[0];
      if (!targetKey || targetKey === oldKey) continue;
      const nextSpec = withPreservedExt(relativeImportSpecifier(newRelPath, `${targetKey}.ts`), link.specifier);
      if (nextSpec !== link.specifier) {
        edits.push({ start: quoteStart, end: quoteEnd, text: `${quote}${nextSpec}${quote}` });
      }
      continue;
    }
    const candidates = resolveSpecifierCandidates(doc.info.relPath, link.specifier, tsconfig);
    if (candidates.includes(oldKey)) {
      const nextSpec = withPreservedExt(relativeImportSpecifier(doc.info.relPath, newRelPath), link.specifier);
      if (nextSpec !== link.specifier) {
        edits.push({ start: quoteStart, end: quoteEnd, text: `${quote}${nextSpec}${quote}` });
      }
    }
  }
  return edits;
}
