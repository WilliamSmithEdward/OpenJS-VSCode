/**
 * Updates workspace imports automatically when JS/TS files are moved or renamed.
 */
import * as vscode from 'vscode';
import { moveImportEdits } from './core/move';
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
        for (const uri of workspace.index.files.keys()) {
          if (workspace.isStub(uri)) continue;
          const doc = await workspace.docAt(uri);
          if (!doc) continue;
          const edits = moveImportEdits(doc, oldRel, newRel, workspace.index.tsconfig);
          for (const e of edits) {
            wsEdit.replace(vscode.Uri.parse(uri), rangeOf(doc, e), e.text);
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
