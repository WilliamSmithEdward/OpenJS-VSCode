import * as assert from 'node:assert';
import * as http from 'node:http';
import * as vscode from 'vscode';
import type { OpenJsApi } from '../extension';

suite('OpenJS Integration Suite', () => {
  let api: OpenJsApi;

  suiteSetup(async () => {
    const ext = vscode.extensions.getExtension<OpenJsApi>('WilliamSmithE.openjs');
    assert.ok(ext, 'OpenJS extension should be installed');
    api = await ext.activate();
    await api.ready();
  });

  test('indexes stubs and workspace files cleanly', () => {
    const stats = api.stats();
    assert.ok(stats.files >= 7, `Expected >= 7 indexed files, got ${stats.files}`);
    assert.ok(stats.symbols > 20, `Expected > 20 symbols, got ${stats.symbols}`);
  });

  test('provides hover, definition, completion, symbols, folding, and TODO highlights in real VS Code', async () => {
    const folder = vscode.workspace.workspaceFolders?.[0];
    assert.ok(folder, 'Workspace folder must be open');

    const appUri = vscode.Uri.joinPath(folder.uri, 'src', 'app.ts');
    const doc = await vscode.workspace.openTextDocument(appUri);
    await vscode.window.showTextDocument(doc);

    // Hover on `greet`
    const text = doc.getText();
    const greetPos = doc.positionAt(text.indexOf('greet(user)') + 1);
    const hovers = await vscode.commands.executeCommand<vscode.Hover[]>('vscode.executeHoverProvider', appUri, greetPos);
    assert.ok(hovers && hovers.length > 0, 'Expected hover on greet()');

    // Definition on `GreeterService`
    const svcPos = doc.positionAt(text.indexOf('new GreeterService') + 5);
    const defs = await vscode.commands.executeCommand<(vscode.Location | vscode.LocationLink)[]>('vscode.executeDefinitionProvider', appUri, svcPos);
    assert.ok(defs && defs.some((d) => ('uri' in d ? d.uri : d.targetUri).path.endsWith('/models.ts')), 'Expected definition in models.ts');

    // Document symbols
    const symbols = await vscode.commands.executeCommand<vscode.DocumentSymbol[]>('vscode.executeDocumentSymbolProvider', appUri);
    assert.ok(symbols && symbols.some((s) => s.name === 'runDemo'), 'Expected runDemo in outline');

    // Document highlights (Read/Write)
    const userPos = doc.positionAt(text.indexOf('user: User') + 1);
    const highlights = await vscode.commands.executeCommand<vscode.DocumentHighlight[]>('vscode.executeDocumentHighlights', appUri, userPos);
    assert.ok(highlights && highlights.length >= 2, 'Expected document highlights on user');

    // Call Hierarchy on `greet`
    const callItems = await vscode.commands.executeCommand<vscode.CallHierarchyItem[]>('vscode.prepareCallHierarchy', appUri, greetPos);
    assert.ok(callItems && callItems.length >= 1, 'Expected Call Hierarchy item for greet');

    // Type Hierarchy on `Account` in syntax_zoo.ts
    const zooUri = vscode.Uri.joinPath(folder.uri, 'src', 'syntax_zoo.ts');
    const zooDoc = await vscode.workspace.openTextDocument(zooUri);
    await vscode.window.showTextDocument(zooDoc);
    const accPos = zooDoc.positionAt(zooDoc.getText().indexOf('class Account') + 7);
    const typeItems = await vscode.commands.executeCommand<vscode.TypeHierarchyItem[]>('vscode.prepareTypeHierarchy', zooUri, accPos);
    assert.ok(typeItems && typeItems.length >= 1, 'Expected Type Hierarchy item for Account');
    await new Promise((r) => setTimeout(r, 350));
    const diags = vscode.languages.getDiagnostics(zooUri);
    assert.strictEqual(diags.length, 0, `Expected 0 diagnostics on syntax_zoo.ts, got: ${diags.map((d) => d.message).join('; ')}`);

    // TODO highlight and method/function reference CodeLenses on models.ts
    const modelsUri = vscode.Uri.joinPath(folder.uri, 'src', 'models.ts');
    const modelsDoc = await vscode.workspace.openTextDocument(modelsUri);
    await vscode.window.showTextDocument(modelsDoc);
    assert.ok(api.todos(modelsUri).length >= 1, 'Expected TODO decoration in models.ts');

    const modelLenses = await vscode.commands.executeCommand<vscode.CodeLens[]>('vscode.executeCodeLensProvider', modelsUri, 20);
    const formatLine = modelsDoc.positionAt(modelsDoc.getText().indexOf('format(user')).line;
    const formatLens = modelLenses?.find((l) => l.range.start.line === formatLine && l.command?.title.includes('reference'));
    assert.ok(formatLens, `Expected references CodeLens above GreeterService.format(), got: ${(modelLenses ?? []).map((l) => `${l.range.start.line}:${l.command?.title}`).join(', ')}`);
  });

  test('discovers tests, package.json script lenses, and opens Settings webview', async () => {
    const folder = vscode.workspace.workspaceFolders?.[0];
    assert.ok(folder);

    // Test Explorer discovery
    assert.ok(api.testCount() >= 2, `Expected >= 2 discovered tests, got ${api.testCount()}`);

    // package.json script Run CodeLens
    const pkgUri = vscode.Uri.joinPath(folder.uri, 'package.json');
    const pkgDoc = await vscode.workspace.openTextDocument(pkgUri);
    await vscode.window.showTextDocument(pkgDoc);
    const lenses = await vscode.commands.executeCommand<vscode.CodeLens[]>('vscode.executeCodeLensProvider', pkgUri);
    assert.ok(lenses && lenses.length >= 2, `Expected >= 2 script CodeLenses in package.json, got ${lenses?.length ?? 0}`);

    // Settings webview opens cleanly
    await vscode.commands.executeCommand('openjs.openSettings');
    assert.strictEqual(api.settingsOpen(), true, 'Expected OpenJS Settings webview to be open');
  });

  test('provides code actions, document formatting, and cross-file rename in real VS Code', async () => {
    const folder = vscode.workspace.workspaceFolders?.[0];
    assert.ok(folder);

    const appUri = vscode.Uri.joinPath(folder.uri, 'src', 'app.ts');
    const appDoc = await vscode.workspace.openTextDocument(appUri);
    await vscode.window.showTextDocument(appDoc);

    // Code Actions (Extract to constant on `greet(user)`)
    const appText = appDoc.getText();
    const exprStart = appText.indexOf('greet(user)');
    const range = new vscode.Range(appDoc.positionAt(exprStart), appDoc.positionAt(exprStart + 'greet(user)'.length));
    const actions = await vscode.commands.executeCommand<(vscode.CodeAction | vscode.Command)[]>(
      'vscode.executeCodeActionProvider',
      appUri,
      range,
    );
    assert.ok(actions && actions.some((a) => 'title' in a && a.title.toLowerCase().includes('extract to constant')), 'Expected Extract to constant code action');

    // Document Formatting runs cleanly
    const edits = await vscode.commands.executeCommand<vscode.TextEdit[]>(
      'vscode.executeFormatDocumentProvider',
      appUri,
      { tabSize: 2, insertSpaces: true },
    );
    assert.ok(Array.isArray(edits) || edits === undefined, 'Expected formatter to return TextEdit[] or undefined');

    // Cross-file Rename on `greet` in models.ts touches both models.ts and app.ts
    const modelsUri = vscode.Uri.joinPath(folder.uri, 'src', 'models.ts');
    const modelsDoc = await vscode.workspace.openTextDocument(modelsUri);
    await vscode.window.showTextDocument(modelsDoc);
    const greetDeclPos = modelsDoc.positionAt(modelsDoc.getText().indexOf('function greet(') + 10);
    const renameEdit = await vscode.commands.executeCommand<vscode.WorkspaceEdit>(
      'vscode.executeDocumentRenameProvider',
      modelsUri,
      greetDeclPos,
      'greetUser',
    );
    assert.ok(renameEdit, 'Expected WorkspaceEdit for rename');
    const touchedFiles = renameEdit.entries().map(([u]) => u.path);
    assert.ok(touchedFiles.some((p) => p.endsWith('/models.ts')), 'Expected rename to touch models.ts');
    assert.ok(touchedFiles.some((p) => p.endsWith('/app.ts')), 'Expected rename to touch app.ts');
  });

  test('exposes loopback MCP server and serves live workspace queries in real VS Code', async () => {
    const endpoint = await api.mcpEndpoint();
    assert.ok(endpoint, 'Expected loopback MCP server endpoint in VS Code >= 1.101');
    const url = new URL(endpoint.url);

    const request = (
      method: string,
      headers: Record<string, string>,
      body?: string,
    ): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> =>
      new Promise((resolve, reject) => {
        const req = http.request(
          {
            hostname: url.hostname,
            port: Number(url.port),
            path: url.pathname,
            method,
            headers: {
              Host: url.host,
              Authorization: `Bearer ${endpoint.token}`,
              ...headers,
            },
          },
          (res) => {
            const chunks: Buffer[] = [];
            res.on('data', (c: Buffer) => chunks.push(c));
            res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
          },
        );
        req.on('error', reject);
        if (body !== undefined) req.write(body);
        req.end();
      });

    // Initialize MCP session
    const init = await request(
      'POST',
      { 'Content-Type': 'application/json' },
      JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25' } }),
    );
    assert.strictEqual(init.status, 200);
    const sessionId = String(init.headers['mcp-session-id'] ?? '');
    assert.ok(sessionId.length > 0, 'Expected Mcp-Session-Id header');
    const initBody = JSON.parse(init.body);
    assert.strictEqual(initBody.result.serverInfo.name, 'openjs');

    const callTool = async (name: string, args: Record<string, unknown> = {}) => {
      const res = await request(
        'POST',
        { 'Content-Type': 'application/json', 'Mcp-Session-Id': sessionId },
        JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name, arguments: args } }),
      );
      assert.strictEqual(res.status, 200);
      return JSON.parse(res.body).result;
    };

    // List tools
    const listRes = await request(
      'POST',
      { 'Content-Type': 'application/json', 'Mcp-Session-Id': sessionId },
      JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }),
    );
    assert.strictEqual(listRes.status, 200);
    const toolList = JSON.parse(listRes.body).result.tools;
    assert.strictEqual(toolList.length, 12, 'Expected 12 OpenJS MCP tools');

    // Workspace summary
    const summary = await callTool('openjs_workspace_summary');
    assert.ok(summary.structuredContent.counts.files >= 4, 'Expected live workspace files in summary');

    // Definition lookup on GreeterService in src/app.ts
    const folder = vscode.workspace.workspaceFolders?.[0];
    assert.ok(folder);
    const appDoc = await vscode.workspace.openTextDocument(vscode.Uri.joinPath(folder.uri, 'src', 'app.ts'));
    const svcPos = appDoc.positionAt(appDoc.getText().indexOf('new GreeterService') + 5);
    const def = await callTool('openjs_find_definition', {
      file: 'src/app.ts',
      line: svcPos.line + 1,
      column: svcPos.character + 1,
    });
    assert.ok(
      def.structuredContent.definitions.some((d: { file: string }) => d.file.endsWith('models.ts')),
      `Expected GreeterService definition in models.ts, got ${JSON.stringify(def.structuredContent.definitions)}`,
    );

    // Path traversal outside workspace is rejected
    const escape = await callTool('openjs_diagnostics', { file: '../../package.json' });
    assert.strictEqual(escape.isError, true, 'Expected path traversal outside workspace to be rejected');

    // Workspace unused/dead-code command is registered in VS Code
    const registeredCommands = await vscode.commands.getCommands(true);
    assert.ok(registeredCommands.includes('openjs.findUnused'), 'Expected openjs.findUnused command to be registered');

    // Unsaved dirty buffer edits (simulating pending Copilot changes before Accept/Save)
    // must evaluate and clear stale diagnostics immediately without waiting for save.
    const origAppText = appDoc.getText();
    const waitForDiag = async (pred: (diags: vscode.Diagnostic[]) => boolean, timeoutMs = 3000): Promise<vscode.Diagnostic[]> => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        const list = vscode.languages.getDiagnostics(appDoc.uri).filter((d) => d.source === 'OpenJS');
        if (pred(list)) return list;
        await new Promise((r) => setTimeout(r, 50));
      }
      return vscode.languages.getDiagnostics(appDoc.uri).filter((d) => d.source === 'OpenJS');
    };
    const replaceFull = async (text: string): Promise<void> => {
      const edit = new vscode.WorkspaceEdit();
      edit.replace(
        appDoc.uri,
        new vscode.Range(appDoc.positionAt(0), appDoc.positionAt(appDoc.getText().length)),
        text,
      );
      assert.strictEqual(await vscode.workspace.applyEdit(edit), true);
    };
    try {
      await replaceFull(`${origAppText}\nconst stalePendingLintVar = 123;\n`);
      assert.strictEqual(appDoc.isDirty, true, 'Expected unsaved dirty buffer');
      const withLint = await waitForDiag((d) => d.some((x) => x.code === 'unused-variable'));
      assert.ok(withLint.some((x) => x.code === 'unused-variable'), 'Expected unused-variable diagnostic on dirty buffer');

      // Now fix the lint in-memory (still unsaved / dirty, like a pending Copilot fix before Accept)
      await replaceFull(`${origAppText}\nexport const fixedPendingVar = 123;\n`);
      assert.strictEqual(appDoc.isDirty, true, 'Buffer should still be dirty before Accept/Save');
      const afterFix = await waitForDiag((d) => !d.some((x) => x.code === 'unused-variable'));
      assert.strictEqual(
        afterFix.some((x) => x.code === 'unused-variable'),
        false,
        'Expected stale unused-variable diagnostic to clear before save',
      );
      const mcpDiag = await callTool('openjs_diagnostics', { file: 'src/app.ts' });
      assert.strictEqual(
        mcpDiag.structuredContent.diagnostics.some((d: { code: string }) => d.code === 'unused-variable'),
        false,
        'Expected live docAt/MCP diagnostics to evaluate the unsaved dirty buffer instead of disk',
      );
    } finally {
      await replaceFull(origAppText);
      await vscode.commands.executeCommand('workbench.action.files.revert');
    }

    // Tear down session cleanly
    const del = await request('DELETE', { 'Mcp-Session-Id': sessionId });
    assert.strictEqual(del.status, 204);
  });
});
