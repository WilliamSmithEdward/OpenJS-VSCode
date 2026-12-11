/**
 * Updates workspace imports automatically when JS/TS files are moved or renamed.
 */
import * as vscode from 'vscode';
import { moveImportEdits } from './core/move';
import { normalizeModulePath, resolveSpecifierCandidates } from './core/tsconfig';
import { rangeOf, type Workspace } from './workspace';

const JS_TS_RE = /\.[cm]?[jt]sx?$/i;

export function registerMove(workspace: Workspace): vscode.Disposable[] {
  return [
    vscode.workspace.onDidRenameFiles(async (event) => {
      const mode = vscode.workspace.getConfiguration('openjs.files').get<'prompt' | 'always' | 'never'>('updateImports', 'prompt');
      if (mode === 'never') return;

      const moved = event.files.filter((f) => JS_TS_RE.test(f.oldUri.path) && JS_TS_RE.test(f.newUri.path));
      if (moved.length === 0) return;

      const wsEdit = new vscode.WorkspaceEdit();
      let editCount = 0;

      for (const { oldUri, newUri } of moved) {
        const oldRel = workspace.relPathFor(oldUri);
        const newRel = workspace.relPathFor(newUri);
        const oldKey = normalizeModulePath(oldRel);
        const stem = oldKey.split('/').pop() ?? '';
        const newUriStr = newUri.toString();
        const candidates = new Set<string>([newUriStr]);
        if (stem) {
          for (const uri of workspace.candidateUris(stem)) candidates.add(uri);
        }
        // Include any file whose indexed imports resolve to `oldKey` (e.g. via tsconfig `paths` aliases).
        for (const [uri, info] of workspace.index.files) {
          if (workspace.isStub(uri) || candidates.has(uri)) continue;
          for (const imp of info.imports) {
            if (resolveSpecifierCandidates(info.relPath, imp.specifier, workspace.index.tsconfig).includes(oldKey)) {
              candidates.add(uri);
              break;
            }
          }
        }
        const results = await Promise.all([...candidates].map(async (uri) => {
          if (workspace.isStub(uri)) return undefined;
          if (uri !== newUriStr && !workspace.index.files.has(uri)) return undefined;
          const doc = await workspace.docAt(uri);
          if (!doc) return undefined;
          const edits = moveImportEdits(doc, oldRel, newRel, workspace.index.tsconfig);
          return edits.length > 0 ? { uri, doc, edits } : undefined;
        }));
        for (const res of results) {
          if (!res) continue;
          for (const e of res.edits) {
            wsEdit.replace(vscode.Uri.parse(res.uri), rangeOf(res.doc, e), e.text);
            editCount++;
          }
        }
      }

      if (editCount === 0) return;
      if (mode === 'prompt') {
        const yes = vscode.l10n.t('Update Imports');
        const choice = await vscode.window.showInformationMessage(
          vscode.l10n.t('Update {0} import(s) for moved file(s)?', editCount),
          yes,
        );
        if (choice !== yes) return;
      }
      await vscode.workspace.applyEdit(wsEdit);
    }),
  ];
}
