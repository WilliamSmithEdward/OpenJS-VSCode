import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { codeActions } from './actions';
import { pathToUrlRegex } from './cdp';
import { check } from './checks';
import { format } from './format';
import { parseEnvKeys } from './frameworks';
import { Index } from './index';
import { parseJsDoc } from './jsdoc';
import { moveImportEdits } from './move';
import { pasteImportEdits } from './paste';
import { folds, importLinks } from './ranges';
import { docsPage, openDoc, Service } from './service';
import { scanStimulusTemplate, stimulusIdentifier } from './stimulus';
import { companionPaths, discoverTests, parseTapOutput, starterTestSource } from './testrunner';
import { parseBiomeJson, parseEslintJson } from './tools';
import { extractPackageTypesEntry, findPackageJsonScripts } from './tsconfig';
import { versionErrors } from './versions';
import { mayMention, wordFilter } from './words';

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

  it('completes relative/node/named imports, links re-exports/dynamic imports, folds JSX/templates, detects duplicate-case, and offers return-type/unreachable actions', () => {
    const index = new Index();
    index.set(openDoc('file:///src/utils/math.ts', 'export function add(a: number, b: number) { return a + b; }\nexport const PI = 3.14;', 'src/utils/math.ts', 'src/utils/math').info);
    const service = new Service(index);

    const relDoc = openDoc('file:///src/app.ts', `import { } from './`, 'src/app.ts', 'src/app');
    expect(service.complete(relDoc, relDoc.src.length).map((c) => c.label)).toContain('./utils/math');

    const nodeDoc = openDoc('file:///src/node_app.ts', `import fs from 'node:f`, 'src/node_app.ts', 'src/node_app');
    expect(service.complete(nodeDoc, nodeDoc.src.length).map((c) => c.label)).toContain('node:fs');

    const namedDoc = openDoc('file:///src/named.ts', `import {  } from './utils/math';`, 'src/named.ts', 'src/named');
    const namedLabels = service.complete(namedDoc, namedDoc.src.indexOf('{ ') + 2).map((c) => c.label);
    expect(namedLabels).toContain('add');
    expect(namedLabels).toContain('PI');

    const linkDoc = openDoc('file:///src/reexp.ts', `export { add } from './utils/math';\nconst lazy = import('./utils/math');\nconst sql = \`SELECT\n  *\`;`, 'src/reexp.ts', 'src/reexp');
    expect(importLinks(linkDoc).map((l) => l.specifier)).toEqual(['./utils/math', './utils/math']);
    expect(folds(linkDoc).length).toBeGreaterThanOrEqual(1);

    const checkSrc = `function pick(x: number) {\n  switch (x) {\n    case 1:\n      return 'a';\n      const dead = 2;\n    case 1:\n      return 'b';\n  }\n}\n`;
    const checkDoc = openDoc('file:///src/check.ts', checkSrc, 'src/check.ts', 'src/check');
    index.set(checkDoc.info);
    const probs = check(checkDoc, service);
    expect(probs.some((p) => p.code === 'duplicate-case')).toBe(true);
    expect(probs.some((p) => p.code === 'unreachable')).toBe(true);

    const deadOff = checkSrc.indexOf('const dead');
    const deadActions = codeActions(checkDoc, { start: deadOff, end: deadOff + 5 }, probs, service);
    expect(deadActions.some((a) => a.title === 'Remove unreachable code')).toBe(true);

    const fnOff = checkSrc.indexOf('pick');
    const retActions = codeActions(checkDoc, { start: fnOff, end: fnOff + 4 }, probs, service);
    expect(retActions.some((a) => a.title === "Add explicit return type ': string'")).toBe(true);
  });

  it('emits constructor parameter inlay hints, ES2016/2017/2018 version checks, and arrow body refactors', () => {
    const index = new Index();
    const src = [
      `class Point { constructor(x: number, y: number) {} }`,
      `const p = new Point(10, 20);`,
      `const dbl = (n: number) => n * 2;`,
      `const obj = (n: number) => { return { n }; };`,
      `async function run(xs: AsyncIterable<number>) { const sq = 2 ** 3; for await (const x of xs) {} }`,
    ].join('\n');
    const doc = openDoc('file:///src/qol3.ts', src, 'src/qol3.ts', 'src/qol3');
    index.set(doc.info);
    const service = new Service(index);

    const hints = service.inlayHints(doc, { parameterNames: 'literals', variableTypes: false, returnTypes: false });
    expect(hints.map((h) => h.label)).toEqual(['x:', 'y:']);

    const vErrs = versionErrors(doc.program, 'ES2015').map((e) => e.message);
    expect(vErrs.some((m) => m.includes('ES2016'))).toBe(true);
    expect(vErrs.some((m) => m.includes('ES2017'))).toBe(true);
    expect(vErrs.some((m) => m.includes('ES2018'))).toBe(true);

    const dblOff = src.indexOf('n * 2');
    const toBlock = codeActions(doc, { start: dblOff, end: dblOff }, [], service);
    expect(toBlock.some((a) => a.title === 'Convert to block body' && a.edits[0]?.text === '{ return n * 2; }')).toBe(true);

    const objOff = src.indexOf('return { n }');
    const toConcise = codeActions(doc, { start: objOff, end: objOff }, [], service);
    expect(toConcise.some((a) => a.title === 'Convert to concise expression body' && a.edits[0]?.text === '({ n })')).toBe(true);
  });

  it('updates re-exports, dynamic imports, and moved-file relative imports on rename, and parses JSDoc @example/@see', () => {
    const caller = openDoc(
      'file:///src/index.ts',
      `export { helper } from './old';\nconst lazy = import('./old');\n`,
      'src/index.ts',
      'src/index',
    );
    const callerEdits = moveImportEdits(caller, 'src/old.ts', 'src/lib/newName.ts');
    expect(callerEdits.map((e) => e.text)).toEqual(["'./lib/newName'", "'./lib/newName'"]);

    const movedSelf = openDoc(
      'file:///src/lib/newName.ts',
      `import { base } from './base';\n`,
      'src/lib/newName.ts',
      'src/lib/newName',
    );
    const selfEdits = moveImportEdits(movedSelf, 'src/old.ts', 'src/lib/newName.ts');
    expect(selfEdits.map((e) => e.text)).toEqual(["'../base'"]);

    const notes = parseJsDoc(`/**\n * Formats a value.\n * @example\n * format(42);\n * @see https://example.com/docs\n */`);
    expect(notes?.examples).toEqual(['format(42);']);
    expect(notes?.see).toEqual(['https://example.com/docs']);
  });

  it('groups pasted named imports, discovers parameterized it.each tests, and pairs __tests__ companion paths', () => {
    const index = new Index();
    const lib = openDoc('file:///src/lib.ts', 'export function foo() {}\nexport function bar() {}', 'src/lib.ts', 'src/lib');
    const fromDoc = openDoc('file:///src/a.ts', `import { foo, bar } from './lib';\nfoo(); bar();`, 'src/a.ts', 'src/a');
    const toDoc = openDoc('file:///src/b.ts', `export const x = 1;\n`, 'src/b.ts', 'src/b');
    index.set(lib.info);
    index.set(fromDoc.info);
    index.set(toDoc.info);
    const service = new Service(index);

    const edits = pasteImportEdits(fromDoc, 'foo(); bar();', toDoc, service);
    expect(edits[0]?.text).toBe(`import { foo, bar } from './lib';\n`);

    const eachDoc = openDoc('file:///src/math.test.ts', `describe('math', () => { it.each([1, 2])('doubles %i', (n) => {}); });`, 'src/math.test.ts', 'src/math.test');
    expect(discoverTests(eachDoc.program).map((t) => t.label)).toEqual(['math', 'doubles %i']);

    expect(companionPaths('src/utils/calc.ts')).toContain('src/utils/__tests__/calc.test.ts');
    expect(companionPaths('src/utils/__tests__/calc.test.ts')).toEqual(['src/utils/calc.ts']);
  });

  it('tracks New calls in Call Hierarchy, emits parameter/const semantic tokens, and resolves inferred Type Definitions', () => {
    const index = new Index();
    const src = [
      `export class Widget { render() { return 1; } }`,
      `export function create(name: string) {`,
      `  const w = new Widget();`,
      `  return w;`,
      `}`,
    ].join('\n');
    const doc = openDoc('file:///src/widget.ts', src, 'src/widget.ts', 'src/widget');
    index.set(doc.info);
    const service = new Service(index);

    const widgetSym = index.findType('Widget')!;
    const createSym = doc.info.symbols.find((s) => s.name === 'create')!;
    expect(service.outgoingCalls(doc, createSym).map((c) => c.callee.name)).toEqual(['Widget']);
    expect(service.incomingCalls(doc, widgetSym).map((c) => c.caller?.name)).toEqual(['create']);

    const toks = service.semanticTokens(doc);
    const nameOff = src.indexOf('name: string');
    const wOff = src.indexOf('const w =') + 'const '.length;
    expect(toks.some((t) => t.start === nameOff && t.type === 'parameter')).toBe(true);
    expect(toks.some((t) => t.start === wOff && t.type === 'variable' && t.modifiers.includes('readonly'))).toBe(true);

    const retWOff = src.indexOf('return w;') + 'return '.length;
    expect(service.typeOfAt(doc, retWOff)?.name).toBe('Widget');
  });

  it('hovers root-level .mjs relative imports, Node default imports (assert/strict, fs), inferred JS returns, and && guards', () => {
    const index = new Index();
    for (const file of ['es.d.ts', 'node.d.ts']) {
      const stubSrc = readFileSync(join(__dirname, '..', '..', 'stubs', file), 'utf8');
      index.set(openDoc(`file:///stubs/${file}`, stubSrc, file, '').info);
    }

    const helperSrc = [
      `import { readFileSync, appendFileSync } from 'node:fs';`,
      `import { isAbsolute, join } from 'node:path';`,
      `export function readText(dir, name) {`,
      `  return readFileSync(join(dir, name), 'utf8');`,
      `}`,
      `export function check(data) {`,
      `  const text = readText('.', 'a.txt').trim();`,
      `  appendFileSync('out.txt', text);`,
      `  return isAbsolute(text) && Array.isArray(data.runs) && data.runs.length > 0;`,
      `}`,
    ].join('\n');
    const testSrc = [
      `import assert from 'node:assert/strict';`,
      `import { readText } from './helper.mjs';`,
      `const here = import.meta.url;`,
      `assert.equal(readText('.', 'a.txt'), 'ok');`,
    ].join('\n');

    const helperDoc = openDoc('file:///helper.mjs', helperSrc, 'helper.mjs', 'helper');
    const testDoc = openDoc('file:///helper.test.mjs', testSrc, 'helper.test.mjs', 'helper.test');
    index.set(helperDoc.info);
    index.set(testDoc.info);
    const service = new Service(index);

    expect(service.hover(helperDoc, helperSrc.indexOf('readText') + 1)?.signature).toBe('function readText(dir, name): string');
    expect(service.hover(helperDoc, helperSrc.indexOf('.trim()') + 2)?.signature).toBe('(method) String.trim(): string');
    expect(service.hover(helperDoc, helperSrc.indexOf('appendFileSync') + 1)?.signature).toContain('appendFileSync');
    expect(service.hover(helperDoc, helperSrc.indexOf('isAbsolute') + 1)?.signature).toContain('isAbsolute');
    expect(service.hover(helperDoc, helperSrc.indexOf('data.runs.length') + 'data.runs.'.length + 1)?.signature).toContain('Array.length: number');

    expect(service.hover(testDoc, testSrc.indexOf('readText') + 1)?.signature).toBe('function readText(dir, name)');
    expect(service.hover(testDoc, testSrc.indexOf('import.meta.url') + 'import.meta.'.length + 1)?.signature).toContain('ImportMeta.url: string');
    expect(service.hover(testDoc, testSrc.indexOf('assert.equal') + 1)?.signature).toBe("import assert from 'node:assert/strict'");
    expect(service.hover(testDoc, testSrc.indexOf('equal(') + 1)?.signature).toContain('function equal');
    expect(service.signatureHelp(testDoc, testSrc.indexOf('assert.equal(') + 'assert.equal('.length)?.params.length).toBeGreaterThanOrEqual(2);
  });

  it('excludes unrelated member/object keys from local rename/highlights and supports #private identifiers', () => {
    const index = new Index();
    const src = [
      `class Vault {`,
      `  #secret = 42;`,
      `  read(obj: { name: string }) {`,
      `    const name = 'local';`,
      `    const record = { name: obj.name, label: name };`,
      `    return this.#secret + record.label.length;`,
      `  }`,
      `}`,
    ].join('\n');
    const doc = openDoc('file:///src/vault.ts', src, 'src/vault.ts', 'src/vault');
    index.set(doc.info);
    const service = new Service(index);

    const localNameOff = src.indexOf("const name = 'local'") + 'const '.length;
    const hl = service.highlights(doc, localNameOff + 1);
    // Should match ONLY `const name` and `label: name` (2 occurrences), NOT `obj.name` or `{ name: ... }`!
    expect(hl.length).toBe(2);
    expect(hl.filter((h) => h.write).length).toBe(1);

    const secretOff = src.indexOf('#secret = 42');
    const privRefs = service.referencesInDoc(doc, '#secret');
    expect(privRefs.length).toBe(2);
    expect(service.highlights(doc, secretOff + 1).length).toBe(2);
    expect(mayMention(wordFilter(src), '#secret')).toBe(true);
  });

  it('infers JSDoc @param types in plain .mjs, primitive coercions, and offers remove-unused/strict-eq/flip-if actions', () => {
    const index = new Index();
    const esSrc = readFileSync(join(__dirname, '..', '..', 'stubs', 'es.d.ts'), 'utf8');
    index.set(openDoc('file:///stubs/es.d.ts', esSrc, 'es.d.ts', '').info);

    const src = [
      `/**`,
      ` * @param {string} raw Input text.`,
      ` */`,
      `export function normalize(raw, val) {`,
      `  const dead = 1;`,
      `  const s = String(val).trim();`,
      `  if (raw == s) {`,
      `    return raw.trim();`,
      `  } else {`,
      `    return s;`,
      `  }`,
      `}`,
    ].join('\n');
    const doc = openDoc('file:///src/norm.mjs', src, 'src/norm.mjs', 'src/norm');
    index.set(doc.info);
    const service = new Service(index);

    expect(service.hover(doc, src.indexOf('raw.trim()') + 1)?.signature).toBe('(parameter) raw: string');
    expect(service.hover(doc, src.indexOf('raw.trim()') + 'raw.'.length + 1)?.signature).toBe('(method) String.trim(): string');
    expect(service.hover(doc, src.indexOf('String(val).trim()') + 'String(val).'.length + 1)?.signature).toBe('(method) String.trim(): string');

    const probs = check(doc, service);
    const deadOff = src.indexOf('dead');
    const deadActs = codeActions(doc, { start: deadOff, end: deadOff + 4 }, probs, service);
    expect(deadActs.some((a) => a.title === "Remove unused variable 'dead'")).toBe(true);

    const eqOff = src.indexOf('raw == s') + 4;
    const eqActs = codeActions(doc, { start: eqOff, end: eqOff }, probs, service);
    expect(eqActs.some((a) => a.title === "Convert '==' to '==='")).toBe(true);

    const ifOff = src.indexOf('if (raw == s)');
    const ifActs = codeActions(doc, { start: ifOff, end: ifOff + 2 }, probs, service);
    expect(ifActs.some((a) => a.title === "Flip 'if' / 'else' branches" && a.edits[0]?.text === 'raw != s')).toBe(true);
  });

  it('infers for..in / for..of Set/Map/string loops, hovers module specifiers, and offers boolean-return/try-catch refactors', () => {
    const index = new Index();
    index.set(openDoc('file:///src/lib.ts', 'export const FOO = 1;\nexport function bar() {}', 'src/lib.ts', 'src/lib').info);
    const src = [
      `import { FOO } from './lib';`,
      `import { readFileSync } from 'node:fs';`,
      `function loops(obj: Record<string, number>, ids: Set<number>, dict: Map<string, boolean>, text: string) {`,
      `  for (const k in obj) { k; }`,
      `  for (const id of ids) { id; }`,
      `  for (const [mk, mv] of dict) { mk; mv; }`,
      `  for (const ch of text) { ch; }`,
      `  if (FOO > 0) { return true; } else { return false; }`,
      `  const data = readFileSync('a', 'utf8');`,
      `  return data;`,
      `}`,
    ].join('\n');
    const doc = openDoc('file:///src/loops.ts', src, 'src/loops.ts', 'src/loops');
    index.set(doc.info);
    const service = new Service(index);

    const modHover = service.hover(doc, src.indexOf("'./lib'") + 2);
    expect(modHover?.signature).toBe('module "./lib"');
    expect(modHover?.summary).toContain('`FOO`');
    expect(modHover?.summary).toContain('`bar`');

    const nodeHover = service.hover(doc, src.indexOf("'node:fs'") + 2);
    expect(nodeHover?.signature).toBe('module "node:fs"');
    expect(nodeHover?.docsUrl).toBe('https://nodejs.org/api/fs.html');

    expect(service.hover(doc, src.indexOf('{ k; }') + 2)?.signature).toBe('const k: string');
    expect(service.hover(doc, src.indexOf('{ id; }') + 2)?.signature).toBe('const id: number');
    expect(service.hover(doc, src.indexOf('{ mk; mv; }') + 2)?.signature).toBe('const mk: string');
    expect(service.hover(doc, src.indexOf('mv; }') + 1)?.signature).toBe('const mv: boolean');
    expect(service.hover(doc, src.indexOf('{ ch; }') + 2)?.signature).toBe('const ch: string');

    const boolIfOff = src.indexOf('if (FOO > 0)');
    const boolActs = codeActions(doc, { start: boolIfOff, end: boolIfOff + 2 }, [], service);
    expect(boolActs.some((a) => a.title === 'Simplify boolean return' && a.edits[0]?.text === 'return FOO > 0;')).toBe(true);

    const stmtStart = src.indexOf("const data = readFileSync('a', 'utf8');");
    const stmtEnd = stmtStart + "const data = readFileSync('a', 'utf8');".length;
    const wrapActs = codeActions(doc, { start: stmtStart, end: stmtEnd }, [], service);
    expect(wrapActs.some((a) => a.title === 'Wrap in try / catch' && a.edits[0]?.text.includes('try {'))).toBe(true);
  });

  it('maps Biome byte spans to exact line/column and tolerates non-JSON preamble in ESLint/Biome output', () => {
    const biome = parseBiomeJson(`(node:1) Warning: experimental\n${JSON.stringify({
      diagnostics: [{
        category: 'lint/style/noVar',
        severity: 'error',
        description: 'Use let or const',
        location: {
          path: { file: 'src/a.ts' },
          sourceCode: 'const ok = 1;\n  var bad = 2;\n',
          span: [16, 19],
        },
      }],
    })}`);
    expect(biome[0]).toMatchObject({ file: 'src/a.ts', line: 1, column: 2, endLine: 1, endColumn: 5, source: 'Biome' });

    const eslint = parseEslintJson(`(node:1) Warning: noisy\n${JSON.stringify([
      { filePath: 'src/b.ts', messages: [{ line: 3, column: 5, message: 'No console', ruleId: 'no-console', severity: 1 }] },
    ])}`);
    expect(eslint[0]).toMatchObject({ file: 'src/b.ts', line: 2, column: 4, code: 'no-console', severity: 'warning' });
  });

  it('extracts conditional package exports types, formats glob/backtick strings safely, and builds case-insensitive Windows CDP URL regexes', () => {
    expect(extractPackageTypesEntry({ types: './dist/index.d.ts' })).toBe('./dist/index.d.ts');
    expect(extractPackageTypesEntry({ typings: './index.d.ts' })).toBe('./index.d.ts');
    expect(extractPackageTypesEntry({
      exports: { '.': { types: './dist/root.d.ts', import: './dist/root.mjs' } },
    })).toBe('./dist/root.d.ts');
    expect(extractPackageTypesEntry({
      exports: {
        '.': {
          import: { types: './dist/index.d.mts', default: './dist/index.mjs' },
          require: { types: './dist/index.d.cts', default: './dist/index.cjs' },
        },
      },
    })).toBe('./dist/index.d.mts');
    expect(extractPackageTypesEntry({
      exports: { types: './shorthand.d.ts', default: './shorthand.js' },
    })).toBe('./shorthand.d.ts');
    expect(extractPackageTypesEntry({
      exports: { './sub': { types: './sub.d.ts' } },
    })).toBeUndefined();

    const unformatted = [
      `function match() {`,
      `const glob = '**/*';`,
      `const bt = '\`';`,
      `// comment with /* and \``,
      `return glob + bt;`,
      `}`,
    ].join('\n');
    const formatted = format(unformatted);
    expect(formatted).toBe([
      `function match() {`,
      `  const glob = '**/*';`,
      `  const bt = '\`';`,
      `  // comment with /* and \``,
      `  return glob + bt;`,
      `}`,
      ``,
    ].join('\n'));

    const here = join(__dirname, 'parity.test.ts');
    const re = new RegExp(pathToUrlRegex(here));
    expect(re.test(pathToFileURL(here).href)).toBe(true);
    if (process.platform === 'win32') {
      const winRe = new RegExp(pathToUrlRegex('f:\\GitHub\\app.ts'));
      expect(winRe.test('file:///f:/GitHub/app.ts')).toBe(true);
      expect(winRe.test('file:///F:/GitHub/app.ts')).toBe(true);
    }
  });

  it('finds package.json scripts past brace globs, links require(), preserves ESM extensions on move, and skips property keys on paste', () => {
    const pkgSrc = JSON.stringify({
      name: 'demo',
      scripts: {
        lint: `eslint '**/*.{js,ts}'`,
        build: `esbuild --define:CFG='{"a":1}'`,
        test: 'vitest run',
      },
    }, null, 2);
    const scripts = findPackageJsonScripts(pkgSrc);
    expect(scripts.map((s) => s.name)).toEqual(['lint', 'build', 'test']);
    expect(pkgSrc.slice(scripts[2].offset, scripts[2].offset + 6)).toBe('"test"');

    const cjsDoc = openDoc(
      'file:///src/app.cjs',
      `const lib = require('./old');\nimport { x } from './old.mjs';\n`,
      'src/app.cjs',
      'src/app',
    );
    expect(importLinks(cjsDoc).map((l) => l.specifier)).toEqual(['./old', './old.mjs']);

    const moveEdits = moveImportEdits(cjsDoc, 'src/old.mjs', 'src/sub/new.mjs');
    expect(moveEdits.map((e) => e.text)).toEqual([`'./sub/new'`, `'./sub/new.mjs'`]);

    const index = new Index();
    const libDoc = openDoc(
      'file:///src/lib.ts',
      `export const foo = 1;\nexport const bar = 2;\nexport const baz = 3;\n`,
      'src/lib.ts',
      'src/lib',
    );
    const fromDoc = openDoc(
      'file:///src/from.ts',
      `import { foo, bar, baz } from './lib';\nexport const x = foo + bar + baz;\n`,
      'src/from.ts',
      'src/from',
    );
    const toDoc = openDoc('file:///src/to.ts', `const obj = { foo: 1 };\n`, 'src/to.ts', 'src/to');
    index.set(libDoc.info);
    index.set(fromDoc.info);
    index.set(toDoc.info);
    const service = new Service(index);
    const pasteEdits = pasteImportEdits(fromDoc, `const y = obj.foo + ({ foo: bar, baz }).baz;`, toDoc, service);
    expect(pasteEdits[0]?.text).toBe(`import { bar, baz } from './lib';\n`);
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
