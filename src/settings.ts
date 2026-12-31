/**
 * Schema-driven, native-themed OpenJS Settings webview page.
 *
 * Features a sticky topbar with live search, User/Workspace scope switcher,
 * modified-indicator sidebar nav, card-based controls (`boolean`, `string`,
 * `number`, `enum`, `stringArray` tag chips, and `severityMap` rule matrix),
 * click-to-copy setting keys, reset-to-default buttons, strict nonce CSP, and
 * live two-way sync with `vscode.workspace.getConfiguration('openjs')`.
 */
import { randomBytes } from 'node:crypto';
import * as vscode from 'vscode';
import { activeFolder } from './launchpad';

type ControlType = 'boolean' | 'string' | 'number' | 'enum' | 'stringArray' | 'severityMap';

const DIAGNOSTIC_CODES = [
  'unused-import',
  'unused-variable',
  'unused-declaration',
  'unused-private-member',
  'unreachable',
  'duplicate-key',
  'duplicate-case',
  'self-compare',
  'deprecated',
  'too-few-arguments',
  'too-many-arguments',
] as const;

interface SettingItem {
  key: string;
  label: string;
  description: string;
  type: ControlType;
  defaultValue: unknown;
  options?: { value: string; label: string }[];
  placeholder?: string;
  min?: number;
}

interface Section {
  id: string;
  title: string;
  subtitle: string;
  items: SettingItem[];
}

export const SECTIONS: Section[] = [
  {
    id: 'runtime',
    title: 'Runtime & Target',
    subtitle: 'Node.js executable and target ECMAScript version.',
    items: [
      { key: 'node.executable', label: 'Node.js Executable', description: 'Path to node (empty auto-detects on PATH).', type: 'string', defaultValue: '', placeholder: 'node' },
      { key: 'js.target', label: 'ECMAScript Target', description: 'Target version (e.g. ES2022). Empty reads tsconfig.json.', type: 'string', defaultValue: '', placeholder: 'Auto (tsconfig.json)' },
    ],
  },
  {
    id: 'index',
    title: 'Indexing',
    subtitle: 'Control workspace scanning, @types indexing, and size limits.',
    items: [
      { key: 'index.nodeModulesTypes', label: 'Index node_modules/@types', description: 'Index @types/* declaration entry points for third-party completion.', type: 'boolean', defaultValue: true },
      { key: 'index.maxFileSize', label: 'Max Indexed File Size (bytes)', description: 'Skip files larger than this threshold.', type: 'number', defaultValue: 1000000, min: 1000 },
      {
        key: 'index.exclude',
        label: 'Excluded Glob Patterns',
        description: 'Directories and files excluded from the workspace symbol index.',
        type: 'stringArray',
        defaultValue: ['**/node_modules/**', '**/.git/**', '**/dist/**', '**/build/**', '**/out/**', '**/.next/**', '**/.nuxt/**', '**/coverage/**'],
        placeholder: '**/generated/**',
      },
    ],
  },
  {
    id: 'problems',
    title: 'Problems & Analyzers',
    subtitle: 'Built-in conservative checks, severity overrides, and external project linters.',
    items: [
      { key: 'diagnostics.enable', label: 'Enable Diagnostics', description: 'Report syntax, compile, and semantic problems.', type: 'boolean', defaultValue: true },
      {
        key: 'diagnostics.scope',
        label: 'Diagnostics Scope',
        description: 'Check open files only, or sweep every workspace file in the background.',
        type: 'enum',
        defaultValue: 'open',
        options: [{ value: 'open', label: 'Open Files' }, { value: 'workspace', label: 'Entire Workspace' }],
      },
      { key: 'diagnostics.problems', label: 'Enable Semantic Checks', description: 'Report unused imports, unreachable code, duplicate keys, and argument count mismatches.', type: 'boolean', defaultValue: true },
      {
        key: 'diagnostics.exclude',
        label: 'Diagnostics Exclude Globs',
        description: 'Files excluded from diagnostics (still indexed for navigation).',
        type: 'stringArray',
        defaultValue: ['**/node_modules/**', '**/dist/**', '**/build/**', '**/out/**'],
        placeholder: '**/vendor/**',
      },
      { key: 'diagnostics.severity', label: 'Per-Rule Diagnostic Severity', description: 'Override severity or turn off individual built-in rules.', type: 'severityMap', defaultValue: {} },
      { key: 'eslint.run', label: 'ESLint', description: 'Run project ESLint on save or live on type via stdin.', type: 'enum', defaultValue: 'onSave', options: [{ value: 'onSave', label: 'On Save' }, { value: 'onType', label: 'On Type (Live Stdin)' }, { value: 'never', label: 'Never' }] },
      { key: 'eslint.command', label: 'ESLint Command', description: 'Custom ESLint command (empty uses node_modules/.bin/eslint).', type: 'string', defaultValue: '', placeholder: 'Auto (node_modules/.bin/eslint)' },
      { key: 'biome.run', label: 'Biome Linter', description: 'Run project Biome linter on save or live on type via stdin.', type: 'enum', defaultValue: 'onSave', options: [{ value: 'onSave', label: 'On Save' }, { value: 'onType', label: 'On Type (Live Stdin)' }, { value: 'never', label: 'Never' }] },
      { key: 'biome.command', label: 'Biome Command', description: 'Custom Biome command (empty uses node_modules/.bin/biome).', type: 'string', defaultValue: '', placeholder: 'Auto (node_modules/.bin/biome)' },
      { key: 'oxlint.run', label: 'Oxlint', description: 'Run project Oxlint automatically on save.', type: 'enum', defaultValue: 'onSave', options: [{ value: 'onSave', label: 'On Save' }, { value: 'never', label: 'Never' }] },
      { key: 'oxlint.command', label: 'Oxlint Command', description: 'Custom Oxlint command (empty uses node_modules/.bin/oxlint).', type: 'string', defaultValue: '', placeholder: 'Auto (node_modules/.bin/oxlint)' },
      { key: 'tsc.run', label: 'TypeScript Compiler (tsc)', description: 'Run project tsc --noEmit on save.', type: 'enum', defaultValue: 'never', options: [{ value: 'onSave', label: 'On Save' }, { value: 'never', label: 'Never' }] },
      { key: 'tsc.command', label: 'tsc Command', description: 'Custom tsc command (empty uses node_modules/.bin/tsc).', type: 'string', defaultValue: '', placeholder: 'Auto (node_modules/.bin/tsc)' },
    ],
  },
  {
    id: 'formatting',
    title: 'Formatting & Files',
    subtitle: 'Built-in token-verified formatter, external formatters, and import automation.',
    items: [
      {
        key: 'format.engine',
        label: 'Formatting Engine',
        description: 'Choose built-in OpenJS formatter, Prettier, or Biome.',
        type: 'enum',
        defaultValue: 'openjs',
        options: [{ value: 'openjs', label: 'OpenJS (Built-in)' }, { value: 'prettier', label: 'Prettier' }, { value: 'biome', label: 'Biome' }],
      },
      {
        key: 'format.semicolons',
        label: 'Semicolons',
        description: 'How the built-in formatter handles semicolons.',
        type: 'enum',
        defaultValue: 'keep',
        options: [{ value: 'keep', label: 'Keep as written' }, { value: 'always', label: 'Always' }],
      },
      { key: 'prettier.command', label: 'Prettier Command', description: 'Custom Prettier command (empty uses node_modules/.bin/prettier).', type: 'string', defaultValue: '', placeholder: 'Auto (node_modules/.bin/prettier)' },
      { key: 'paste.addImports', label: 'Paste with Imports', description: 'Add missing import statements when pasting code from another JS/TS file.', type: 'boolean', defaultValue: true },
      {
        key: 'files.updateImports',
        label: 'Update Imports on Move/Rename',
        description: 'Rewrite relative import specifiers across the workspace when moving files.',
        type: 'enum',
        defaultValue: 'prompt',
        options: [{ value: 'prompt', label: 'Prompt' }, { value: 'always', label: 'Always' }, { value: 'never', label: 'Never' }],
      },
    ],
  },
  {
    id: 'hints',
    title: 'CodeLens, Hints & TODOs',
    subtitle: 'Visual Studio-style inline type, parameter, reference, and comment annotations.',
    items: [
      { key: 'codeLens.references', label: 'Reference Count CodeLens', description: 'Show reference counts above declarations.', type: 'boolean', defaultValue: true },
      { key: 'codeLens.implementations', label: 'Implementation Count CodeLens', description: 'Show implementation counts above classes and interfaces.', type: 'boolean', defaultValue: true },
      { key: 'codeLens.overrides', label: 'Override CodeLens', description: 'Show overridden base methods above subclass methods.', type: 'boolean', defaultValue: true },
      { key: 'inlayHints.parameterNames', label: 'Parameter Name Hints', description: 'Show parameter names at call sites.', type: 'enum', defaultValue: 'literals', options: [{ value: 'none', label: 'None' }, { value: 'literals', label: 'Literals' }, { value: 'all', label: 'All' }] },
      { key: 'inlayHints.variableTypes', label: 'Variable Type Hints', description: 'Show inferred type hints for untyped variables (double-click to insert).', type: 'boolean', defaultValue: false },
      { key: 'inlayHints.returnTypes', label: 'Return Type Hints', description: 'Show inferred return type hints for untyped functions (double-click to insert).', type: 'boolean', defaultValue: false },
      { key: 'todo.keywords', label: 'TODO Highlight Keywords', description: 'Comment keywords highlighted in the editor and scroll bar.', type: 'stringArray', defaultValue: ['TODO', 'FIXME', 'HACK', 'XXX', 'BUG'], placeholder: 'NOTE' },
    ],
  },
  {
    id: 'testing',
    title: 'Testing',
    subtitle: 'Vitest, Jest, and built-in node --test runner configuration.',
    items: [
      { key: 'test.command', label: 'Custom Test Command', description: 'Override auto-detected Vitest / Jest / node --test command.', type: 'string', defaultValue: '', placeholder: 'Auto-detect (vitest / jest / node --test)' },
    ],
  },
  {
    id: 'mcp',
    title: 'MCP Server',
    subtitle: 'Expose live read-only OpenJS code intelligence to AI agents over loopback Streamable HTTP.',
    items: [
      { key: 'mcp.enabled', label: 'Enable MCP Server', description: 'Expose definitions, references, symbols, types, hierarchies, module graph, diagnostics, tests, rename preview, and dead-code analysis to MCP-capable agents in VS Code.', type: 'boolean', defaultValue: true },
    ],
  },
];

function readState(scope: 'workspace' | 'global'): { values: Record<string, unknown>; modified: Record<string, boolean>; hasWorkspace: boolean } {
  const folder = activeFolder();
  const hasWorkspace = Boolean(vscode.workspace.workspaceFolders?.length);
  const cfg = vscode.workspace.getConfiguration('openjs', scope === 'workspace' ? folder?.uri : undefined);
  const values: Record<string, unknown> = {};
  const modified: Record<string, boolean> = {};
  for (const sec of SECTIONS) {
    for (const item of sec.items) {
      const val = cfg.get(item.key, item.defaultValue);
      values[item.key] = val;
      modified[item.key] = JSON.stringify(val) !== JSON.stringify(item.defaultValue);
    }
  }
  return { values, modified, hasWorkspace };
}

function buildHtml(nonce: string): string {
  const schemaJson = JSON.stringify({ sections: SECTIONS, codes: DIAGNOSTIC_CODES }).replace(/</g, '\\u003c');
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';">
<style nonce="${nonce}">
  :root {
    --radius: 6px;
    --border: var(--vscode-panel-border, rgba(128,128,128,0.25));
    --surface: var(--vscode-sideBar-background, var(--vscode-editor-background));
    --card: var(--vscode-editorWidget-background, var(--vscode-editor-background));
    --muted: var(--vscode-descriptionForeground);
    --accent: var(--vscode-focusBorder, #3794ff);
  }
  * { box-sizing: border-box; }
  body { margin: 0; color: var(--vscode-foreground); background: var(--vscode-editor-background); font-family: var(--vscode-font-family); font-size: var(--vscode-font-size, 13px); line-height: 1.5; }
  .topbar { position: sticky; top: 0; z-index: 10; display: flex; flex-wrap: wrap; align-items: center; gap: 12px; padding: 14px 24px; background: var(--vscode-editor-background); border-bottom: 1px solid var(--border); }
  .brand { display: flex; align-items: center; gap: 8px; font-size: 16px; font-weight: 600; margin-right: auto; }
  .badge { font-size: 11px; font-weight: 500; padding: 2px 8px; border-radius: 999px; background: var(--vscode-badge-background); color: var(--vscode-badge-foreground); }
  .search { flex: 1 1 220px; max-width: 360px; padding: 6px 10px; border-radius: var(--radius); border: 1px solid var(--vscode-input-border, var(--border)); background: var(--vscode-input-background); color: var(--vscode-input-foreground); outline: none; }
  .search:focus { border-color: var(--accent); }
  .segmented { display: inline-flex; border: 1px solid var(--border); border-radius: var(--radius); overflow: hidden; }
  .segmented button { border: none; background: transparent; color: var(--vscode-foreground); padding: 5px 12px; cursor: pointer; font-size: 12px; }
  .segmented button.active { background: var(--vscode-button-background); color: var(--vscode-button-foreground); }
  .segmented button:disabled { opacity: 0.45; cursor: not-allowed; }
  .btn-ghost { border: 1px solid var(--border); background: transparent; color: var(--vscode-foreground); padding: 5px 10px; border-radius: var(--radius); cursor: pointer; font-size: 12px; }
  .btn-ghost:hover { background: var(--vscode-list-hoverBackground); }
  .layout { display: grid; grid-template-columns: 220px 1fr; min-height: calc(100vh - 58px); }
  @media (max-width: 720px) { .layout { grid-template-columns: 1fr; } .nav { display: flex; overflow-x: auto; border-right: none; border-bottom: 1px solid var(--border); } }
  .nav { padding: 16px 10px; border-right: 1px solid var(--border); background: var(--surface); }
  .nav-item { display: flex; align-items: center; justify-content: space-between; width: 100%; text-align: left; padding: 8px 12px; margin-bottom: 2px; border: none; border-radius: var(--radius); background: transparent; color: var(--vscode-foreground); cursor: pointer; font-size: 13px; }
  .nav-item:hover { background: var(--vscode-list-hoverBackground); }
  .nav-item.active { background: var(--vscode-list-activeSelectionBackground); color: var(--vscode-list-activeSelectionForeground); font-weight: 600; }
  .dot { width: 7px; height: 7px; border-radius: 50%; background: var(--accent); display: inline-block; }
  .content { padding: 20px 28px 64px; max-width: 860px; }
  .section { margin-bottom: 32px; }
  .section-header { margin-bottom: 14px; padding-bottom: 8px; border-bottom: 1px solid var(--border); }
  .section-header h2 { margin: 0 0 2px; font-size: 15px; font-weight: 600; }
  .section-header p { margin: 0; color: var(--muted); font-size: 12px; }
  .setting { display: grid; grid-template-columns: 1fr auto; gap: 8px 20px; align-items: start; padding: 14px 16px; margin-bottom: 10px; border-radius: var(--radius); border: 1px solid var(--border); background: var(--card); }
  .setting.wide { grid-template-columns: 1fr; }
  .setting.modified { border-left: 3px solid var(--accent); }
  .setting-title { font-weight: 600; display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
  .setting-key { font-family: var(--vscode-editor-font-family, monospace); font-size: 11px; color: var(--muted); font-weight: 400; cursor: pointer; padding: 1px 5px; border-radius: 4px; }
  .setting-key:hover { background: var(--vscode-list-hoverBackground); color: var(--vscode-foreground); }
  .setting-desc { margin-top: 3px; color: var(--muted); font-size: 12px; }
  .control { display: flex; align-items: center; gap: 8px; }
  .text-input, .select-input { min-width: 220px; padding: 5px 9px; border-radius: var(--radius); border: 1px solid var(--vscode-input-border, var(--border)); background: var(--vscode-input-background); color: var(--vscode-input-foreground); }
  .reset-btn { border: none; background: transparent; color: var(--muted); cursor: pointer; font-size: 11px; padding: 2px 6px; border-radius: 4px; }
  .reset-btn:hover { background: var(--vscode-list-hoverBackground); color: var(--vscode-foreground); }
  .chips { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; }
  .chip { display: inline-flex; align-items: center; gap: 6px; padding: 3px 8px; border-radius: 999px; background: var(--vscode-badge-background); color: var(--vscode-badge-foreground); font-size: 12px; font-family: var(--vscode-editor-font-family, monospace); }
  .chip button { border: none; background: transparent; color: inherit; cursor: pointer; font-weight: 700; padding: 0; }
  .add-row { display: flex; gap: 6px; margin-top: 8px; }
  .sev-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(240px, 1fr)); gap: 8px; margin-top: 8px; }
  .sev-item { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 6px 10px; border-radius: var(--radius); border: 1px solid var(--border); }
  .sev-code { font-family: var(--vscode-editor-font-family, monospace); font-size: 12px; }
</style>
</head>
<body>
  <div class="topbar">
    <div class="brand">OpenJS Settings <span id="modBadge" class="badge">0 modified</span></div>
    <input id="search" class="search" type="search" placeholder="Search OpenJS settings..." />
    <div class="segmented">
      <button id="scopeGlobal" type="button">User</button>
      <button id="scopeWorkspace" type="button">Workspace</button>
    </div>
    <button id="openJson" class="btn-ghost" type="button">Open JSON</button>
  </div>
  <div class="layout">
    <nav id="nav" class="nav"></nav>
    <main id="content" class="content"></main>
  </div>
  <script nonce="${nonce}">
    const vscode = acquireVsCodeApi();
    const SCHEMA = ${schemaJson};
    let state = { scope: 'workspace', values: {}, modified: {}, hasWorkspace: true };
    let activeSection = SCHEMA.sections[0].id;
    let query = '';

    const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; };

    function render() {
      const modCount = Object.values(state.modified).filter(Boolean).length;
      document.getElementById('modBadge').textContent = modCount === 1 ? '1 modified' : modCount + ' modified';
      document.getElementById('scopeGlobal').className = state.scope === 'global' ? 'active' : '';
      const wsBtn = document.getElementById('scopeWorkspace');
      wsBtn.className = state.scope === 'workspace' ? 'active' : '';
      wsBtn.disabled = !state.hasWorkspace;

      const nav = document.getElementById('nav');
      nav.innerHTML = '';
      for (const sec of SCHEMA.sections) {
        const btn = el('button', 'nav-item' + (sec.id === activeSection && !query ? ' active' : ''));
        btn.type = 'button';
        btn.appendChild(el('span', '', sec.title));
        if (sec.items.some((i) => state.modified[i.key])) btn.appendChild(el('span', 'dot'));
        btn.addEventListener('click', () => {
          activeSection = sec.id;
          query = '';
          document.getElementById('search').value = '';
          render();
          document.getElementById('sec-' + sec.id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        });
        nav.appendChild(btn);
      }

      const content = document.getElementById('content');
      content.innerHTML = '';
      const q = query.trim().toLowerCase();

      for (const sec of SCHEMA.sections) {
        const items = sec.items.filter((i) => !q || (i.label + ' ' + i.key + ' ' + i.description).toLowerCase().includes(q));
        if (items.length === 0) continue;

        const secEl = el('section', 'section');
        secEl.id = 'sec-' + sec.id;
        const hdr = el('div', 'section-header');
        hdr.appendChild(el('h2', '', sec.title));
        hdr.appendChild(el('p', '', sec.subtitle));
        secEl.appendChild(hdr);

        for (const item of items) {
          const isWide = item.type === 'stringArray' || item.type === 'severityMap';
          const card = el('div', 'setting' + (isWide ? ' wide' : '') + (state.modified[item.key] ? ' modified' : ''));
          const meta = el('div');
          const title = el('div', 'setting-title');
          title.appendChild(el('span', '', item.label));
          const keyChip = el('span', 'setting-key', 'openjs.' + item.key);
          keyChip.title = 'Click to copy setting key';
          keyChip.addEventListener('click', () => vscode.postMessage({ type: 'copy', text: 'openjs.' + item.key }));
          title.appendChild(keyChip);
          if (state.modified[item.key]) {
            const rst = el('button', 'reset-btn', 'Reset');
            rst.type = 'button';
            rst.addEventListener('click', () => vscode.postMessage({ type: 'reset', key: item.key, scope: state.scope }));
            title.appendChild(rst);
          }
          meta.appendChild(title);
          meta.appendChild(el('div', 'setting-desc', item.description));
          card.appendChild(meta);

          const val = state.values[item.key];
          if (item.type === 'boolean') {
            const ctrl = el('div', 'control');
            const cb = el('input');
            cb.type = 'checkbox';
            cb.checked = Boolean(val);
            cb.addEventListener('change', () => vscode.postMessage({ type: 'set', key: item.key, value: cb.checked, scope: state.scope }));
            ctrl.appendChild(cb);
            card.appendChild(ctrl);
          } else if (item.type === 'enum') {
            const ctrl = el('div', 'control');
            const sel = el('select', 'select-input');
            for (const o of item.options || []) {
              const opt = el('option', '', o.label);
              opt.value = o.value;
              if (val === o.value) opt.selected = true;
              sel.appendChild(opt);
            }
            sel.addEventListener('change', () => vscode.postMessage({ type: 'set', key: item.key, value: sel.value, scope: state.scope }));
            ctrl.appendChild(sel);
            card.appendChild(ctrl);
          } else if (item.type === 'string' || item.type === 'number') {
            const ctrl = el('div', 'control');
            const inp = el('input', 'text-input');
            inp.type = item.type === 'number' ? 'number' : 'text';
            inp.value = String(val ?? '');
            if (item.placeholder) inp.placeholder = item.placeholder;
            if (item.min !== undefined) inp.min = String(item.min);
            inp.addEventListener('change', () => vscode.postMessage({ type: 'set', key: item.key, value: item.type === 'number' ? Number(inp.value) : inp.value, scope: state.scope }));
            ctrl.appendChild(inp);
            card.appendChild(ctrl);
          } else if (item.type === 'stringArray') {
            const arr = Array.isArray(val) ? [...val] : [];
            const chips = el('div', 'chips');
            arr.forEach((entry, idx) => {
              const chip = el('span', 'chip');
              chip.appendChild(el('span', '', String(entry)));
              const rm = el('button', '', '×');
              rm.type = 'button';
              rm.addEventListener('click', () => {
                const next = arr.filter((_, i) => i !== idx);
                vscode.postMessage({ type: 'set', key: item.key, value: next, scope: state.scope });
              });
              chip.appendChild(rm);
              chips.appendChild(chip);
            });
            card.appendChild(chips);
            const addRow = el('div', 'add-row');
            const inp = el('input', 'text-input');
            inp.type = 'text';
            inp.placeholder = item.placeholder || 'Add item...';
            const addBtn = el('button', 'btn-ghost', 'Add');
            addBtn.type = 'button';
            const submit = () => {
              const v = inp.value.trim();
              if (!v || arr.includes(v)) return;
              vscode.postMessage({ type: 'set', key: item.key, value: [...arr, v], scope: state.scope });
            };
            addBtn.addEventListener('click', submit);
            inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); });
            addRow.appendChild(inp);
            addRow.appendChild(addBtn);
            card.appendChild(addRow);
          } else if (item.type === 'severityMap') {
            const map = (val && typeof val === 'object') ? { ...val } : {};
            const grid = el('div', 'sev-grid');
            for (const code of SCHEMA.codes) {
              const row = el('div', 'sev-item');
              row.appendChild(el('span', 'sev-code', code));
              const sel = el('select', 'select-input');
              sel.style.minWidth = '110px';
              for (const [v, label] of [['', 'Default'], ['error', 'Error'], ['warning', 'Warning'], ['information', 'Info'], ['hint', 'Hint'], ['off', 'Off']]) {
                const opt = el('option', '', label);
                opt.value = v;
                if ((map[code] || '') === v) opt.selected = true;
                sel.appendChild(opt);
              }
              sel.addEventListener('change', () => {
                const next = { ...map };
                if (sel.value) next[code] = sel.value;
                else delete next[code];
                vscode.postMessage({ type: 'set', key: item.key, value: next, scope: state.scope });
              });
              row.appendChild(sel);
              grid.appendChild(row);
            }
            card.appendChild(grid);
          }
          secEl.appendChild(card);
        }
        content.appendChild(secEl);
      }
    }

    document.getElementById('search').addEventListener('input', (e) => { query = e.target.value; render(); });
    document.getElementById('scopeGlobal').addEventListener('click', () => vscode.postMessage({ type: 'scope', scope: 'global' }));
    document.getElementById('scopeWorkspace').addEventListener('click', () => vscode.postMessage({ type: 'scope', scope: 'workspace' }));
    document.getElementById('openJson').addEventListener('click', () => vscode.postMessage({ type: 'openJson', scope: state.scope }));

    window.addEventListener('message', (ev) => {
      if (ev.data?.type === 'state') {
        state = ev.data;
        render();
      }
    });
    vscode.postMessage({ type: 'ready' });
  </script>
</body>
</html>`;
}

export function registerSettingsPage(): { disposables: vscode.Disposable[]; isOpen: () => boolean } {
  let panel: vscode.WebviewPanel | undefined;
  let currentScope: 'workspace' | 'global' = vscode.workspace.workspaceFolders?.length ? 'workspace' : 'global';

  const pushState = (): void => {
    if (!panel) return;
    if (currentScope === 'workspace' && !vscode.workspace.workspaceFolders?.length) {
      currentScope = 'global';
    }
    panel.webview.postMessage({ type: 'state', scope: currentScope, ...readState(currentScope) });
  };

  const open = (): void => {
    if (panel) {
      panel.reveal();
      pushState();
      return;
    }
    panel = vscode.window.createWebviewPanel('openjs.settings', vscode.l10n.t('OpenJS Settings'), vscode.ViewColumn.One, {
      enableScripts: true,
      retainContextWhenHidden: true,
    });
    panel.webview.html = buildHtml(randomBytes(16).toString('hex'));

    const msgSub = panel.webview.onDidReceiveMessage(async (msg: { type?: string; key?: string; value?: unknown; scope?: 'workspace' | 'global'; text?: string }) => {
      const target = (msg.scope ?? currentScope) === 'workspace' && vscode.workspace.workspaceFolders?.length
        ? vscode.ConfigurationTarget.Workspace
        : vscode.ConfigurationTarget.Global;
      if (msg.type === 'ready') {
        pushState();
      } else if (msg.type === 'scope' && msg.scope) {
        currentScope = msg.scope;
        pushState();
      } else if (msg.type === 'set' && msg.key) {
        await vscode.workspace.getConfiguration('openjs').update(msg.key, msg.value, target);
        pushState();
      } else if (msg.type === 'reset' && msg.key) {
        await vscode.workspace.getConfiguration('openjs').update(msg.key, undefined, target);
        pushState();
      } else if (msg.type === 'copy' && msg.text) {
        await vscode.env.clipboard.writeText(msg.text);
        void vscode.window.showInformationMessage(vscode.l10n.t('Copied {0}', msg.text));
      } else if (msg.type === 'openJson') {
        await vscode.commands.executeCommand(
          target === vscode.ConfigurationTarget.Workspace ? 'workbench.action.openWorkspaceSettingsFile' : 'workbench.action.openSettingsJson',
        );
      }
    });

    const cfgSub = vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('openjs')) pushState();
    });
    panel.onDidDispose(() => {
      msgSub.dispose();
      cfgSub.dispose();
      panel = undefined;
    });
  };

  return {
    isOpen: () => Boolean(panel),
    disposables: [
      vscode.commands.registerCommand('openjs.openSettings', open),
      { dispose: () => panel?.dispose() },
    ],
  };
}
