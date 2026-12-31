import { describe, expect, it } from 'vitest';
import { codeActions } from './actions';
import { check } from './checks';
import { Index } from './index';
import { openDoc, Service, type Doc } from './service';
import { normalizeModulePath } from './tsconfig';
import { extractPackageEntryPoints, findWorkspaceUnused, type UnusedAnalysisHost } from './unused';

function checkSrc(src: string, file = 'src/sample.ts') {
  const index = new Index();
  const service = new Service(index);
  const doc = openDoc(`file:///ws/${file}`, src, file, normalizeModulePath(file));
  index.set(doc.info);
  return { doc, service, problems: check(doc, service) };
}

describe('Scope- & role-aware dead/unused code checks', () => {
  it('catches unused imports even when property keys, member accesses, type members, or JSX attrs share the same name', () => {
    const src = [
      "import { status, id, name, foo } from './api';",
      'interface User { name: string }',
      'export function render(res: { status: number }, user: User) {',
      '  const obj = { id: 1 };',
      '  return <div foo="bar">{res.status + obj.id + user.name.length}</div>;',
      '}',
    ].join('\n');
    const { problems } = checkSrc(src, 'src/view.tsx');
    const unusedImports = problems.filter((p) => p.code === 'unused-import').map((p) => p.message);
    expect(unusedImports).toHaveLength(4);
    expect(unusedImports.some((m) => m.includes("'status'"))).toBe(true);
    expect(unusedImports.some((m) => m.includes("'id'"))).toBe(true);
    expect(unusedImports.some((m) => m.includes("'name'"))).toBe(true);
    expect(unusedImports.some((m) => m.includes("'foo'"))).toBe(true);
  });

  it('does not false-positive on JSDoc-only type imports or classic JSX React import', () => {
    const jsDocSrc = [
      "import { Config } from './types';",
      '/** @param {Config} cfg */',
      'export function init(cfg) { return cfg; }',
    ].join('\n');
    expect(checkSrc(jsDocSrc, 'src/init.js').problems.filter((p) => p.code === 'unused-import')).toEqual([]);

    const jsxSrc = [
      "import React from 'react';",
      'export function App() { return <div>hi</div>; }',
    ].join('\n');
    expect(checkSrc(jsxSrc, 'src/App.tsx').problems.filter((p) => p.code === 'unused-import')).toEqual([]);
  });

  it('catches non-literal, destructured, write-only, and cross-scope shadowed unused locals while respecting rest siblings and using', () => {
    const src = [
      'export function demo(input: { a: number; b: number; secret: string; rest1: number }, list: number[]) {',
      '  const computed = list.map((x) => x * 2);',
      '  const { a, b } = input;',
      '  const { secret, ...safe } = input;',
      '  const [first, second] = list;',
      '  let writeOnly = 0;',
      '  writeOnly = 1;',
      '  writeOnly += 2;',
      '  writeOnly++;',
      '  using handle = { [Symbol.dispose]() {} };',
      '  return a + first + safe.rest1;',
      '}',
      'export function f1() { const tmp = 1; return 0; }',
      'export function f2() { const tmp = 2; return 0; }',
    ].join('\n');
    const { doc, service, problems } = checkSrc(src);
    const vars = problems.filter((p) => p.code === 'unused-variable').map((p) => doc.src.slice(p.start, p.end));
    expect(vars).toContain('computed');
    expect(vars).toContain('b');
    expect(vars).toContain('second');
    expect(vars).toContain('writeOnly');
    expect(vars.filter((v) => v === 'tmp')).toHaveLength(2);
    // Rest sibling `secret` and `using handle` must NOT be flagged
    expect(vars).not.toContain('secret');
    expect(vars).not.toContain('handle');

    // Quick fix must NOT offer auto-removal for side-effecting call `list.map(...)`, but SHOULD for pure `tmp = 1`
    const compOff = src.indexOf('computed');
    const compActions = codeActions(doc, { start: compOff, end: compOff + 8 }, problems, service);
    expect(compActions.some((a) => a.title.includes("Prefix 'computed'"))).toBe(true);
    expect(compActions.some((a) => a.title.includes("Remove unused variable 'computed'"))).toBe(false);

    const tmpOff = src.indexOf('tmp = 1');
    const tmpActions = codeActions(doc, { start: tmpOff, end: tmpOff + 3 }, problems, service);
    expect(tmpActions.some((a) => a.title === "Remove unused variable 'tmp'")).toBe(true);
  });

  it('catches unused non-exported functions (including self-recursive), classes, interfaces, types, and enums', () => {
    const src = [
      'function deadHelper(n: number): number {',
      '  return n > 0 ? deadHelper(n - 1) : 0;',
      '}',
      'class UnusedBox {}',
      'interface UnusedShape { x: number }',
      'type UnusedAlias = string;',
      'enum UnusedEnum { A = 1 }',
      'function usedHelper() { return 1; }',
      'export function main() { return usedHelper(); }',
    ].join('\n');
    const { doc, service, problems } = checkSrc(src);
    const decls = problems.filter((p) => p.code === 'unused-declaration').map((p) => doc.src.slice(p.start, p.end));
    expect(decls).toEqual(['deadHelper', 'UnusedBox', 'UnusedShape', 'UnusedAlias', 'UnusedEnum']);

    // Quick fix removes unused declaration
    const fnOff = src.indexOf('deadHelper');
    const acts = codeActions(doc, { start: fnOff, end: fnOff + 10 }, problems, service);
    expect(acts.some((a) => a.title === "Remove unused declaration 'deadHelper'")).toBe(true);
  });

  it('catches unused #private and TS private class fields/methods without flagging used or public members', () => {
    const src = [
      'export class Service {',
      '  #used = 1;',
      '  #deadField = 2;',
      '  #writeOnly = 0;',
      '  #deadMethod() { return 3; }',
      '  private deadTsProp = 4;',
      '  private usedTsProp = 5;',
      '  private deadTsMethod() { return 6; }',
      '  constructor(public id: string, private unusedParamProp: number) {',
      '    this.#writeOnly = 9;',
      '  }',
      '  run() { return this.#used + this.usedTsProp; }',
      '}',
    ].join('\n');
    const { doc, problems } = checkSrc(src);
    const priv = problems.filter((p) => p.code === 'unused-private-member').map((p) => doc.src.slice(p.start, p.end));
    expect(priv).toContain('#deadField');
    expect(priv).toContain('#writeOnly');
    expect(priv).toContain('#deadMethod');
    expect(priv).toContain('deadTsProp');
    expect(priv).toContain('deadTsMethod');
    expect(priv).toContain('unusedParamProp');
    expect(priv).not.toContain('#used');
    expect(priv).not.toContain('usedTsProp');
    expect(priv).not.toContain('id');
  });

  it('flags multi-statement unreachable tails, exhaustive if/else & try/catch termination, and if(false) blocks', () => {
    const src = [
      'export function a(cond: boolean) {',
      '  if (cond) { return 1; } else { return 2; }',
      '  const x = 1;',
      '  console.log(x);',
      '}',
      'export function b() {',
      '  try { return 1; } catch { throw new Error(); }',
      '  return 2;',
      '}',
      'export function c() {',
      '  if (false) { console.log(1); }',
      '  return 0;',
      '}',
    ].join('\n');
    const { problems } = checkSrc(src);
    const unreach = problems.filter((p) => p.code === 'unreachable');
    expect(unreach).toHaveLength(3);
    // First unreachable spans BOTH `const x = 1;` and `console.log(x);`
    expect(src.slice(unreach[0].start, unreach[0].end)).toContain('console.log(x)');
  });
});

describe('Workspace dead-code analysis (unused exports & orphan files)', () => {
  it('extracts package.json entry points and maps compiled outputs to src counterparts', () => {
    const entries = extractPackageEntryPoints(JSON.stringify({
      main: './out/extension.js',
      bin: { cli: 'dist/cli.js' },
      exports: { '.': { import: './dist/index.mjs' } },
      scripts: { build: 'node esbuild.js' },
    }));
    expect(entries).toContain('src/extension.ts');
    expect(entries).toContain('src/cli.ts');
    expect(entries).toContain('src/index.mts');
    expect(entries).toContain('esbuild.js');
  });

  it('detects unused exports (distinguishing internal use) and unreferenced orphan files while skipping entries/tests', async () => {
    const files: Record<string, string> = {
      'src/extension.ts': [
        "import { activeHelper } from './helpers';",
        'export function activate() { return activeHelper(); }',
      ].join('\n'),
      'src/helpers.ts': [
        'export function activeHelper() { return internalOnlyExport(); }',
        'export function internalOnlyExport() { return 1; }',
        'export function deadExport() { return 2; }',
      ].join('\n'),
      'src/orphan.ts': 'export const orphaned = 99;\n',
      'src/helpers.test.ts': "import { activeHelper } from './helpers';\nactiveHelper();\n",
    };

    const index = new Index();
    const service = new Service(index);
    const docs = new Map<string, Doc>();
    for (const [rel, src] of Object.entries(files)) {
      const uri = `file:///ws/${rel}`;
      const doc = openDoc(uri, src, rel, normalizeModulePath(rel));
      index.set(doc.info);
      docs.set(uri, doc);
    }

    const host: UnusedAnalysisHost = {
      index,
      service,
      isStub: () => false,
      displayPath: (u) => index.files.get(u)?.relPath ?? u,
      docAt: async (u) => docs.get(u),
      textAt: async (u) => {
        const d = docs.get(u);
        return d ? { src: d.src } : undefined;
      },
      candidateUris: (word) => [...docs.entries()].filter(([, d]) => d.src.includes(word)).map(([u]) => u),
      stimulusControllerRefs: () => [],
      packageEntryPaths: () => ['src/extension.ts'],
    };

    const res = await findWorkspaceUnused(host);

    // `src/orphan.ts` is unreferenced; `src/extension.ts` (entry) & `src/helpers.test.ts` (test) are NOT
    expect(res.unreferencedFiles.map((f) => f.file)).toEqual(['src/orphan.ts']);

    // `activeHelper` is used externally; `internalOnlyExport` is unused export with usedInternally=true;
    // `deadExport` is unused export with usedInternally=false; `activate` is in entry file so skipped.
    const names = res.unusedExports.map((e) => `${e.name}:${e.usedInternally}`);
    expect(names).toContain('internalOnlyExport:true');
    expect(names).toContain('deadExport:false');
    expect(names).not.toContain('activeHelper:false');
    expect(names).not.toContain('activate:false');
  });
});
