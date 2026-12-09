/**
 * Paste-with-imports adapter using VS Code's `registerDocumentPasteEditProvider`
 * API when running on VS Code 1.97+.
 */
import * as vscode from 'vscode';
import { pasteImportEdits } from './core/paste';
import { SELECTOR } from './providers';
import { rangeOf, type Workspace } from './workspace';

const MIME = 'application/vnd.openjs.copy-source';

interface PasteApi {
  registerDocumentPasteEditProvider?: (
    selector: vscode.DocumentSelector,
    provider: {
      prepareDocumentPaste?(doc: vscode.TextDocument, ranges: readonly vscode.Range[], dt: vscode.DataTransfer): void;
      provideDocumentPasteEdits?(doc: vscode.TextDocument, ranges: readonly vscode.Range[], dt: vscode.DataTransfer): Promise<unknown[] | undefined>;
    },
    metadata: { copyMimeTypes: string[]; pasteMimeTypes: string[]; providedPasteEditKinds: unknown[] },
  ) => vscode.Disposable;
}

export function registerPaste(workspace: Workspace): { disposables: vscode.Disposable[] } {
  const disposables: vscode.Disposable[] = [];
  const langs = vscode.languages as unknown as PasteApi;
  const vs = vscode as unknown as {
    DocumentPasteEdit?: new (insertText: string, title: string, kind: unknown) => { additionalEdit?: vscode.WorkspaceEdit };
    DocumentDropOrPasteEditKind?: { Empty: unknown };
  };
  if (typeof langs.registerDocumentPasteEditProvider !== 'function' || !vs.DocumentPasteEdit || !vs.DocumentDropOrPasteEditKind) {
    return { disposables };
  }
  const PasteEditCtor = vs.DocumentPasteEdit;
  const emptyKind = vs.DocumentDropOrPasteEditKind.Empty;

  disposables.push(
    langs.registerDocumentPasteEditProvider(
      SELECTOR,
      {
        prepareDocumentPaste(document, ranges, dataTransfer) {
          const text = ranges.map((r) => document.getText(r)).join('\n');
          dataTransfer.set(MIME, new vscode.DataTransferItem(JSON.stringify({ uri: document.uri.toString(), text })));
        },
        async provideDocumentPasteEdits(document, _ranges, dataTransfer) {
          if (!vscode.workspace.getConfiguration('openjs.paste', document.uri).get<boolean>('addImports', true)) {
            return undefined;
          }
          const raw = await dataTransfer.get(MIME)?.asString();
          if (!raw) return undefined;
          try {
            const payload = JSON.parse(raw) as { uri: string; text: string };
            const fromDoc = await workspace.docAt(payload.uri);
            if (!fromDoc) return undefined;
            const toDoc = workspace.doc(document);
            const edits = pasteImportEdits(fromDoc, payload.text, toDoc, workspace.service);
            if (edits.length === 0) return undefined;
            const pasteEdit = new PasteEditCtor(payload.text, vscode.l10n.t('Paste with imports'), emptyKind);
            const wsEdit = new vscode.WorkspaceEdit();
            for (const e of edits) wsEdit.replace(document.uri, rangeOf(toDoc, e), e.text);
            pasteEdit.additionalEdit = wsEdit;
            return [pasteEdit];
          } catch {
            return undefined;
          }
        },
      },
      {
        copyMimeTypes: [MIME],
        pasteMimeTypes: [MIME],
        providedPasteEditKinds: [emptyKind],
      },
    ),
  );
  return { disposables };
}
