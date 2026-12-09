import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { codeActions } from './actions';
import { check } from './checks';
import { parseEnvKeys } from './frameworks';
import { Index } from './index';
import { docsPage, openDoc, Service } from './service';
import { scanStimulusTemplate, stimulusIdentifier } from './stimulus';
import { parseTapOutput, starterTestSource } from './testrunner';
import { parseBiomeJson } from './tools';

describe('Parity features: hierarchy, highlights, return-type hints, Biome, TAP', () => {
  it('computes Type Hierarchy supertypes/subtypes and Call Hierarchy incoming/outgoing', () => {
    const index = new Index();
    const service = new Service(index);
    const doc = openDoc(
      'file:///src/hier.ts',
      `export class Base { run() { return 1; } }\nexport class Child extends Base { run() { return helper(); } }\nexport function helper() { return 42; }\nexport function entry() { return helper(); }\n`,
      'src/hier.ts',
      'src/hier',
    );
    index.set(doc.info);

    const childSym = index.findType('Child')!;
    const baseSym = index.findType('Base')!;
    expect(service.supertypesOf(childSym).map((s) => s.name)).toEqual(['Base']);
    expect(index.subtypesOf(baseSym).map((s) => s.name)).toEqual(['Child']);

    const entrySym = doc.info.symbols.find((s) => s.name === 'entry')!;
    const helperSym = doc.info.symbols.find((s) => s.name === 'helper')!;
    expect(service.outgoingCalls(doc, entrySym).map((c) => c.callee.name)).toEqual(['helper']);
    expect(service.incomingCalls(doc, helperSym).map((c) => c.caller?.name)).toEqual(['run', 'entry']);
  });

  it('classifies Read vs Write highlights and infers return-type inlay hints', () => {
    const index = new Index();
    const service = new Service(index);
    const doc = openDoc(
      'file:///src/rw.ts',
      `function compute() {\n  let total = 0;\n  total = total + 1;\n  return total;\n}\n`,
      'src/rw.ts',
      'src/rw',
    );
    index.set(doc.info);

    const totalOff = doc.src.indexOf('total = 0');
    const hl = service.highlights(doc, totalOff + 1);
    expect(hl.length).toBe(4);
    expect(hl.filter((h) => h.write).length).toBe(2); // declaration + assignment LHS
    expect(hl.filter((h) => !h.write).length).toBe(2); // RHS + return

    const hints = service.inlayHints(doc, { parameterNames: 'none', variableTypes: false, returnTypes: true });
    expect(hints.some((h) => h.label === ': number')).toBe(true);
  });

  it('parses Biome JSON diagnostics, TAP output, and generates starter test source', () => {
    const biome = parseBiomeJson(JSON.stringify({
      diagnostics: [{ category: 'lint/style/noVar', severity: 'error', description: 'Use let or const', location: { path: { file: 'src/a.ts' } } }],
    }));
    expect(biome[0]).toMatchObject({ file: 'src/a.ts', code: 'lint/style/noVar', severity: 'error', source: 'Biome' });

    const tap = parseTapOutput(`TAP version 13\nok 1 - greets calmly\nnot ok 2 - greets loudly\nok 3 - pending test # SKIP\n`);
    expect(tap).toEqual([
      { label: 'greets calmly', outcome: 'passed' },
      { label: 'greets loudly', outcome: 'failed' },
      { label: 'pending test', outcome: 'skipped' },
    ]);

    expect(starterTestSource('./models', 'models')).toContain("describe('models'");
  });

  it('derives Stimulus controller identifiers and scans data-controller / data-action template references', () => {
    expect(stimulusIdentifier('app/javascript/controllers/hello_controller.js')).toBe('hello');
    expect(stimulusIdentifier('resources/js/controllers/admin/user_profile_controller.ts')).toBe('admin--user-profile');
    expect(stimulusIdentifier('src/utils/format.ts')).toBeUndefined();

    const html = `<div data-controller="hello admin--user-profile"><button data-action="click->hello#greet submit->admin--user-profile#save:prevent"></button></div>`;
    const refs = scanStimulusTemplate(html);
    expect(refs.filter((r) => r.kind === 'controller').map((r) => r.controller)).toEqual(['hello', 'admin--user-profile']);
    expect(refs.filter((r) => r.kind === 'action').map((r) => `${r.controller}#${r.method}`)).toEqual(['hello#greet', 'admin--user-profile#save']);

    const jsDoc = docsPage({ kind: 'class', name: 'Array', fqn: 'Array', uri: '', start: 0, end: 0, nameStart: 0, nameEnd: 0 });
    expect(jsDoc).toBe('https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Array');
    const webDoc = docsPage({ kind: 'function', name: 'fetch', fqn: 'fetch', uri: '', start: 0, end: 0, nameStart: 0, nameEnd: 0 });
    expect(webDoc).toBe('https://developer.mozilla.org/en-US/docs/Web/API/fetch');
    const nodeDoc = docsPage({ kind: 'function', name: 'readFile', fqn: 'node:fs.readFile', uri: '', start: 0, end: 0, nameStart: 0, nameEnd: 0 });
    expect(nodeDoc).toBe('https://nodejs.org/api/fs.html');
  });

  it('extracts .env key names only without retaining values', () => {
    const envText = `# comment\nAPI_KEY=super-secret-value\nexport DATABASE_URL="postgres://..."\nINVALID LINE\n`;
    const keys = parseEnvKeys(envText);
    expect(keys.map((k) => k.name)).toEqual(['API_KEY', 'DATABASE_URL']);
    expect(envText.slice(keys[0].start, keys[0].end)).toBe('API_KEY');
    expect(envText.slice(keys[1].start, keys[1].end)).toBe('DATABASE_URL');
  });

  it('offers Add async modifier and Prefix unused variable Quick Fixes', () => {
    const index = new Index();
    const service = new Service(index);
    const src = `function load() {\n  const unused = 1;\n  return await fetch('/api');\n}\n`;
    const doc = openDoc('file:///src/load.ts', src, 'src/load.ts', 'src/load');
    index.set(doc.info);
    const problems = check(doc, service);

    const unusedOff = src.indexOf('unused');
    const unusedActions = codeActions(doc, { start: unusedOff, end: unusedOff + 6 }, problems, service);
    expect(unusedActions.some((a) => a.title === "Prefix 'unused' with '_'" && a.edits[0]?.text === '_unused')).toBe(true);

    const awaitOff = src.indexOf('await');
    const asyncActions = codeActions(doc, { start: awaitOff, end: awaitOff + 5 }, problems, service);
    expect(asyncActions.some((a) => a.title === "Add 'async' modifier" && a.edits[0]?.text === 'async ' && a.edits[0]?.start === 0)).toBe(true);
  });

  it('completes tsconfig.json paths aliases inside import specifiers', () => {
    const index = new Index();
    index.tsconfig = { paths: { '@/*': ['src/*'], '@config': ['src/config.ts'] } };
    index.set(openDoc('file:///src/models/user.ts', 'export class User {}', 'src/models/user.ts', 'src/models/user').info);
    const caller = openDoc('file:///src/app.ts', `import { User } from '@/`, 'src/app.ts', 'src/app');
    index.set(caller.info);
    const service = new Service(index);

    const items = service.complete(caller, caller.src.length).map((c) => c.label);
    expect(items).toContain('@/models/user');
  });

  it('hovers built-in constants, object-literal constants, local constants, switch-case constants, namespaces, and this', () => {
    const index = new Index();
    const esSrc = readFileSync(join(__dirname, '..', '..', 'stubs', 'es.d.ts'), 'utf8');
    index.set(openDoc('file:///stubs/es.d.ts', esSrc, 'es.d.ts', '').info);

    const src = [
      `export const CONFIG = { HOST: 'localhost', PORT: 3000 } as const;`,
      `const limit = Number.MAX_SAFE_INTEGER;`,
      `const iter = Symbol.iterator;`,
      `const pi = Math.PI;`,
      `const fmt = Intl.DateTimeFormat;`,
      `class Box {`,
      `  run(mode: number) {`,
      `    const localCfg = { retries: 3 };`,
      `    switch (mode) {`,
      `      case 1:`,
      `        const step = -1;`,
      `        return this && CONFIG.PORT + localCfg.retries + step + limit + pi;`,
      `    }`,
      `  }`,
      `}`,
    ].join('\n');
    const doc = openDoc('file:///src/consts.ts', src, 'src/consts.ts', 'src/consts');
    index.set(doc.info);
    const service = new Service(index);

    const hoverAt = (needle: string, occurrence = 0) => {
      let idx = -1;
      for (let i = 0; i <= occurrence; i++) idx = src.indexOf(needle, idx + 1);
      return service.hover(doc, idx + 1);
    };

    expect(hoverAt('MAX_SAFE_INTEGER')?.signature).toContain('MAX_SAFE_INTEGER: number');
    expect(hoverAt('MAX_SAFE_INTEGER')?.summary).toContain('largest exact integer');
    expect(hoverAt('iterator')?.signature).toContain('iterator: symbol');
    expect(hoverAt('PI')?.signature).toContain('PI: number');
    expect(hoverAt('DateTimeFormat')?.signature).toContain('DateTimeFormat');
    expect(hoverAt('PORT', 0)?.signature).toContain('PORT: number');
    expect(hoverAt('PORT', 1)?.signature).toContain('PORT: number');
    expect(hoverAt('retries', 1)?.signature).toBe('const retries: number');
    expect(hoverAt('step', 1)?.signature).toBe('const step: number = -1');
    expect(hoverAt('limit', 0)?.signature).toBe('const limit: number');
    expect(hoverAt('this')?.signature).toBe('this: Box');
  });

  it('infers destructured bindings, array callback params, ternary/nullish, super, param JSDoc, constructor signature help, and refactors', () => {
    const index = new Index();
    const src = [
      `export const CFG = { PORT: 8080, HOST: 'localhost' } as const;`,
      `export class Base {`,
      `  /** Base service constructor. */`,
      `  constructor(host: string, port: number) {}`,
      `}`,
      `export class Child extends Base {`,
      `  /** @param target The user to greet. */`,
      `  greet(target: string, items: string[], maybe?: number) {`,
      `    const { PORT } = CFG;`,
      `    const [first] = items;`,
      `    const mapped = items.map((item) => item.toUpperCase());`,
      `    const chosen = maybe ?? 42;`,
      `    const label = maybe ? 'yes' : 'no';`,
      `    var legacy = 1;`,
      `    const msg = 'Hello, ' + target + '!';`,
      `    const b = new Base('a', 80);`,
      `    return super && PORT && first && mapped && chosen && label && legacy && msg && b;`,
      `  }`,
      `}`,
    ].join('\n');
    const doc = openDoc('file:///src/qol.ts', src, 'src/qol.ts', 'src/qol');
    index.set(doc.info);
    const service = new Service(index);

    const hoverAt = (needle: string, occurrence = 0) => {
      let idx = -1;
      for (let i = 0; i <= occurrence; i++) idx = src.indexOf(needle, idx + 1);
      return service.hover(doc, idx + 1);
    };

    expect(hoverAt('PORT', 1)?.signature).toBe('const PORT: number');
    expect(hoverAt('first', 1)?.signature).toBe('const first: string');
    expect(hoverAt('item.toUpperCase')?.signature).toBe('(parameter) item: string');
    expect(hoverAt('chosen', 1)?.signature).toBe('const chosen: number');
    expect(hoverAt('label', 1)?.signature).toBe('const label: string');
    expect(hoverAt('super')?.signature).toBe('super: Base');
    expect(hoverAt('target', 1)?.summary).toBe('The user to greet.');

    const newOff = src.indexOf(`new Base('a', `) + `new Base('a', `.length;
    const sig = service.signatureHelp(doc, newOff);
    expect(sig?.params.map((p) => p.label)).toEqual(['host: string', 'port: number']);
    expect(sig?.activeParam).toBe(1);

    const varOff = src.indexOf('var legacy');
    const varActions = codeActions(doc, { start: varOff, end: varOff + 3 }, [], service);
    expect(varActions.some((a) => a.title === "Convert 'var' to 'const'" && a.edits[0]?.text === 'const')).toBe(true);

    const plusOff = src.indexOf(`'Hello, ' + target`) + 10;
    const tplActions = codeActions(doc, { start: plusOff, end: plusOff }, [], service);
    expect(tplActions.some((a) => a.title === 'Convert to template literal' && a.edits[0]?.text === '`Hello, ${target}!`')).toBe(true);
  });

  it('parses all bundled ES/DOM/Node stubs cleanly with descriptions', () => {
    const stubsDir = join(__dirname, '..', '..', 'stubs');
    for (const file of ['es.d.ts', 'dom.d.ts', 'node.d.ts']) {
      const src = readFileSync(join(stubsDir, file), 'utf8');
      const doc = openDoc(`file:///stubs/${file}`, src, file, '');
      expect(doc.errors).toEqual([]);
      expect(doc.info.symbols.length).toBeGreaterThan(5);
      const described = doc.info.symbols.filter((s) => Boolean(s.summary)).length;
      expect(described).toBeGreaterThan(5);
    }
  });
});
