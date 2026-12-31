import { describe, expect, it } from 'vitest';
import { codeActions, type CoreEdit } from './actions';
import { check } from './checks';
import { Index } from './index';
import { importLinks } from './ranges';
import { openDoc, Service, type Doc } from './service';
import { normalizeModulePath } from './tsconfig';
import { extractPackageEntryPoints, extractPackageWorkspaces, findWorkspaceUnused, type UnusedAnalysisHost } from './unused';

function applyEdits(src: string, edits: readonly CoreEdit[]): string {
  const sorted = [...edits].sort((a, b) => b.start - a.start);
  let out = src;
  for (const e of sorted) out = out.slice(0, e.start) + e.text + out.slice(e.end);
  return out;
}

function makeWorkspace(files: Record<string, string>, entryPaths: string[] = []): { host: UnusedAnalysisHost; docs: Map<string, Doc> } {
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
    packageEntryPaths: () => entryPaths,
  };
  return { host, docs };
}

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

  it('catches write-only compound/update private fields, if(true) else branches, and switch cases with nested if/try while respecting nested break', () => {
    const src = [
      'export class Counter {',
      '  #hits = 0;',
      '  #ticks = 0;',
      '  #live = 0;',
      '  bump() {',
      '    this.#hits += 1;',
      '    this.#ticks++;',
      '    this.#live++;',
      '  }',
      '  value() { return this.#live; }',
      '}',
      'export function branchCheck(flag: boolean) {',
      '  if (true) { return 1; } else { return 2; }',
      '}',
      'export function switchTerminates(k: number, ok: boolean) {',
      '  switch (k) {',
      '    case 1: if (ok) return 1; else return 2;',
      '    default: try { return 3; } catch { throw new Error(); }',
      '  }',
      '  return 99;',
      '}',
      'export function switchWithConditionalBreak(k: number, ok: boolean) {',
      '  switch (k) {',
      '    case 1: if (ok) break; return 1;',
      '    default: return 2;',
      '  }',
      '  return 3;',
      '}',
    ].join('\n');
    const { doc, problems } = checkSrc(src);
    const priv = problems.filter((p) => p.code === 'unused-private-member').map((p) => doc.src.slice(p.start, p.end));
    expect(priv).toContain('#hits');
    expect(priv).toContain('#ticks');
    expect(priv).not.toContain('#live');

    const unreachTexts = problems.filter((p) => p.code === 'unreachable').map((p) => src.slice(p.start, p.end));
    expect(unreachTexts).toContain('{ return 2; }');
    expect(unreachTexts.some((t) => t.startsWith('return 99'))).toBe(true);
    expect(unreachTexts.some((t) => t.startsWith('return 3'))).toBe(false);
  });

  it('keeps Quick Fixes syntactically safe for destructuring, constant branches, and shared-line statements', () => {
    // 1. Destructuring `const { a, b } = input` must NOT offer whole-line variable deletion
    const destrSrc = 'export function f(input: { a: number; b: number }) {\n  const { a, b } = input;\n  return a;\n}\n';
    const d1 = checkSrc(destrSrc);
    const bOff = destrSrc.indexOf('b }');
    const bActs = codeActions(d1.doc, { start: bOff, end: bOff + 1 }, d1.problems, d1.service);
    expect(bActs.some((a) => a.title.includes("Prefix 'b'"))).toBe(true);
    expect(bActs.some((a) => a.title.includes("Remove unused variable 'b'"))).toBe(false);

    // 2. `if (false) { dead(); } else { keep(); }` quick fix unwraps to `{ keep(); }` cleanly
    const ifFalseElse = 'export function f() {\n  if (false) {\n    dead();\n  } else {\n    return 1;\n  }\n}\n';
    const d2 = checkSrc(ifFalseElse);
    const p2 = d2.problems.find((p) => p.code === 'unreachable')!;
    const act2 = codeActions(d2.doc, { start: p2.start, end: p2.end }, d2.problems, d2.service)
      .find((a) => a.title.startsWith('Remove unreachable'))!;
    expect(act2).toBeDefined();
    const fixed2 = applyEdits(ifFalseElse, act2.edits);
    expect(fixed2).toContain('return 1;');
    expect(fixed2).not.toContain('dead()');
    expect(openDoc('file:///ws/fixed2.ts', fixed2, 'fixed2.ts', 'fixed2').errors).toEqual([]);

    // 3. `if (true) { return 1; } else { dead(); }` quick fix keeps `{ return 1; }` cleanly
    const ifTrueElse = 'export function f() {\n  if (true) { return 1; } else { dead(); }\n}\n';
    const d3 = checkSrc(ifTrueElse);
    const p3 = d3.problems.find((p) => p.code === 'unreachable')!;
    const act3 = codeActions(d3.doc, { start: p3.start, end: p3.end }, d3.problems, d3.service)
      .find((a) => a.title.startsWith('Remove unreachable'))!;
    expect(act3).toBeDefined();
    const fixed3 = applyEdits(ifTrueElse, act3.edits);
    expect(fixed3).toContain('{ return 1; }');
    expect(fixed3).not.toContain('dead()');
    expect(openDoc('file:///ws/fixed3.ts', fixed3, 'fixed3.ts', 'fixed3').errors).toEqual([]);

    // 4. Shared-line `return 1; dead();` removes ONLY `dead();` without wiping `return 1;` or leaving stray `;`
    const sameLine = 'export function f() {\n  return 1; dead();\n}\n';
    const d4 = checkSrc(sameLine);
    const p4 = d4.problems.find((p) => p.code === 'unreachable')!;
    const act4 = codeActions(d4.doc, { start: p4.start, end: p4.end }, d4.problems, d4.service)
      .find((a) => a.title === 'Remove unreachable code')!;
    const fixed4 = applyEdits(sameLine, act4.edits);
    expect(fixed4.trim()).toBe('export function f() {\n  return 1; \n}');
    expect(openDoc('file:///ws/fixed4.ts', fixed4, 'fixed4.ts', 'fixed4').errors).toEqual([]);

    // 5. Shared-line `const a = 1; const b = 2;` removes ONLY `const b = 2;` without leaving stray `;`
    const sharedVar = 'export function f() {\n  const a = 1; const b = 2;\n  return a;\n}\n';
    const d5 = checkSrc(sharedVar);
    const bVarOff = sharedVar.indexOf('b = 2');
    const act5 = codeActions(d5.doc, { start: bVarOff, end: bVarOff + 1 }, d5.problems, d5.service)
      .find((a) => a.title === "Remove unused variable 'b'")!;
    const fixed5 = applyEdits(sharedVar, act5.edits);
    expect(fixed5).toContain('const a = 1;');
    expect(fixed5).not.toContain('const b = 2');
    expect(fixed5).not.toContain('; ;');
    expect(openDoc('file:///ws/fixed5.ts', fixed5, 'fixed5.ts', 'fixed5').errors).toEqual([]);

    // 6. Standalone unreachable `return 99;` deletes the whole line including trailing `;`
    const soloUnreach = 'export function f() {\n  return 1;\n  return 99;\n}\n';
    const d6 = checkSrc(soloUnreach);
    const p6 = d6.problems.find((p) => p.code === 'unreachable')!;
    const act6 = codeActions(d6.doc, { start: p6.start, end: p6.end }, d6.problems, d6.service)
      .find((a) => a.title === 'Remove unreachable code')!;
    expect(applyEdits(soloUnreach, act6.edits)).toBe('export function f() {\n  return 1;\n}\n');
  });

  it('prevents generic type params and destructured method/catch params from masking unused outer bindings', () => {
    const src = [
      "import { T, K, V, x, message } from './types';",
      'export function identity<T>(arg: T): T { return arg; }',
      'export interface Pair<K, V> { key: K; value: V; }',
      'export class Box<T> { value!: T; }',
      'export type Wrap<T> = { inner: T };',
      'export const api = {',
      '  run({ x } = { x: 1 }) { return x; },',
      '  handle() {',
      '    try { return 1; } catch ({ message }: any) { return message; }',
      '  },',
      '};',
    ].join('\n');
    const { doc, problems } = checkSrc(src);
    const unusedImports = problems.filter((p) => p.code === 'unused-import').map((p) => doc.src.slice(p.start, p.end));
    expect(unusedImports).toEqual(['T', 'K', 'V', 'x', 'message']);
  });

  it('handles declaration merging, script-mode global interface augmentations, infinite loops, and unused namespaces', () => {
    // 1. Declaration merging: `interface Foo` merged with `export class Foo` must NOT be flagged
    const mergedSrc = [
      'interface Foo { tag: string }',
      'export class Foo { tag = "ok"; }',
    ].join('\n');
    expect(checkSrc(mergedSrc).problems.filter((p) => p.code === 'unused-declaration')).toEqual([]);

    // 2. Script-mode `.ts` file augmenting global `Window` vs genuinely unused local interface
    const scriptGlobalSrc = [
      'interface Window { myAppFlag?: boolean; }',
      'interface UnusedLocalShape { n: number; }',
    ].join('\n');
    const sg = checkSrc(scriptGlobalSrc, 'src/global.ts');
    const sgDecls = sg.problems.filter((p) => p.code === 'unused-declaration').map((p) => sg.doc.src.slice(p.start, p.end));
    expect(sgDecls).toEqual(['UnusedLocalShape']);

    // 3. Unreachable code after unconditional `while (true)` and `for (;;)` without direct break,
    //    while staying silent when a direct or labeled break exists
    const loopSrc = [
      'export function a() {',
      '  while (true) { if (Math.random() > 2) return 1; }',
      '  return 2;',
      '}',
      'export function b() {',
      '  for (;;) { throw new Error("stop"); }',
      '  return 3;',
      '}',
      'export function c(cond: boolean) {',
      '  while (true) { if (cond) break; }',
      '  return 4;',
      '}',
      'export function d(items: number[]) {',
      '  outer: while (true) { for (const n of items) { if (n > 0) break outer; } }',
      '  return 5;',
      '}',
    ].join('\n');
    const lr = checkSrc(loopSrc);
    const lrTexts = lr.problems.filter((p) => p.code === 'unreachable').map((p) => loopSrc.slice(p.start, p.end));
    expect(lrTexts.some((t) => t.startsWith('return 2'))).toBe(true);
    expect(lrTexts.some((t) => t.startsWith('return 3'))).toBe(true);
    expect(lrTexts.some((t) => t.startsWith('return 4'))).toBe(false);
    expect(lrTexts.some((t) => t.startsWith('return 5'))).toBe(false);

    // 4. Unused non-exported namespace + Quick Fix removal
    const nsSrc = [
      'namespace UnusedNs {',
      '  export const a = 1;',
      '}',
      'namespace UsedNs {',
      '  export const b = 2;',
      '}',
      'export const out = UsedNs.b;',
    ].join('\n');
    const nr = checkSrc(nsSrc);
    const nsDecls = nr.problems.filter((p) => p.code === 'unused-declaration').map((p) => nr.doc.src.slice(p.start, p.end));
    expect(nsDecls).toEqual(['UnusedNs']);
    const nsOff = nsSrc.indexOf('UnusedNs');
    const nsAct = codeActions(nr.doc, { start: nsOff, end: nsOff + 8 }, nr.problems, nr.service)
      .find((a) => a.title === "Remove unused declaration 'UnusedNs'");
    expect(nsAct).toBeDefined();
    expect(applyEdits(nsSrc, nsAct!.edits)).not.toContain('UnusedNs');
  });
});

describe('Workspace dead-code analysis (unused exports & orphan files)', () => {
  it('extracts package.json entry points (including monorepo prefixes) and workspaces patterns', () => {
    const entries = extractPackageEntryPoints(JSON.stringify({
      main: './out/extension.js',
      bin: { cli: 'dist/cli.js' },
      exports: { '.': { import: './dist/index.mjs' } },
      scripts: { build: 'node esbuild.js', prep: 'node "./scripts/gen.mjs"' },
    }));
    expect(entries).toContain('src/extension.ts');
    expect(entries).toContain('src/cli.ts');
    expect(entries).toContain('src/index.mts');
    expect(entries).toContain('esbuild.js');
    expect(entries).toContain('scripts/gen.mjs');

    const monoEntries = extractPackageEntryPoints(
      JSON.stringify({ main: './dist/entry.js' }),
      'packages/ui',
    );
    expect(monoEntries).toContain('packages/ui/dist/entry.js');
    expect(monoEntries).toContain('packages/ui/src/entry.ts');

    expect(extractPackageWorkspaces(JSON.stringify({
      workspaces: ['packages/*', './apps/web/', '!packages/ignored', '../outside'],
    }))).toEqual(['packages/*', 'apps/web']);
    expect(extractPackageWorkspaces(JSON.stringify({
      workspaces: { packages: ['libs/*'] },
    }))).toEqual(['libs/*']);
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

  it('uses import graph to catch common export names, handle aliased exports, multi-hop barrels, namespaces, and CJS require', async () => {
    const { host } = makeWorkspace({
      'src/index.ts': [
        "export * from './core';",
        "import { explicitIdx } from './core/index';",
        "import { publicApi } from './aliased';",
        "import * as ns from './nsMod';",
        "import * as reExpNs from './reExpNsMod';",
        "import * as typeofNs from './typeofNsMod';",
        "const cjs = require('./cjsMod');",
        'export { reExpNs };',
        'export type WholeNs = typeof typeofNs;',
        'export function main() {',
        '  const init = 1;', // Same name as unused export `init` in `src/common.ts`!
        '  const x: ns.LiveType = { v: 1 };',
        '  return init + explicitIdx() + publicApi() + ns.usedFn() + cjs.usedCjs() + x.v;',
        '}',
      ].join('\n'),
      'src/reExpNsMod.ts': 'export function keptViaNamespaceReExport() { return 1; }\n',
      'src/typeofNsMod.ts': 'export function keptViaTypeofNamespace() { return 2; }\n',
      'src/core/index.ts': [
        "export * from './deep';",
        "export { picked as publicPicked } from './selective';",
        'export function explicitIdx() { return 1; }',
      ].join('\n'),
      'src/core/deep.ts': 'export function deepPublic() { return 1; }\n',
      'src/core/selective.ts': [
        'export function picked() { return 1; }',
        'export function notPicked() { return 2; }',
      ].join('\n'),
      'src/common.ts': [
        'export function init() { return 0; }',
        'export const config = { a: 1 };',
      ].join('\n'),
      'src/aliased.ts': [
        'function internalHelper() { return 1; }',
        'function deadInternal() { return 2; }',
        'export { internalHelper as publicApi, deadInternal as deadAlias };',
      ].join('\n'),
      'src/nsMod.ts': [
        'export interface LiveType { v: number }',
        'export interface DeadType { v: number }',
        'export function usedFn() { return 1; }',
        'export function deadFn() { return 2; }',
      ].join('\n'),
      'src/cjsMod.js': [
        'export function usedCjs() { return 1; }',
        'export function deadCjs() { return 2; }',
      ].join('\n'),
    }, ['src/index.ts']);

    const res = await findWorkspaceUnused(host, { includeLocal: false });
    const unusedNames = res.unusedExports.map((e) => e.name);

    // Common names (`init`, `config`) caught even though `src/index.ts` defines a local `init`
    expect(unusedNames).toContain('init');
    expect(unusedNames).toContain('config');

    // Aliased export `publicApi` is live; `deadAlias` is unused with usedInternally=false (export clause doesn't count as internal read)
    expect(unusedNames).not.toContain('publicApi');
    expect(unusedNames).not.toContain('internalHelper');
    const deadAlias = res.unusedExports.find((e) => e.name === 'deadAlias');
    expect(deadAlias).toBeDefined();
    expect(deadAlias?.usedInternally).toBe(false);

    // Multi-hop barrel `deepPublic`, explicit `./core/index` import `explicitIdx`, and named re-export `picked` are live; `notPicked` is unused
    expect(unusedNames).not.toContain('deepPublic');
    expect(unusedNames).not.toContain('explicitIdx');
    expect(unusedNames).not.toContain('picked');
    expect(unusedNames).toContain('notPicked');

    // Namespace `import * as ns` and CJS `require` track individual property & type accesses;
    // re-exported namespaces (`export { reExpNs }`) and `typeof ns` escape whole
    expect(unusedNames).not.toContain('usedFn');
    expect(unusedNames).not.toContain('LiveType');
    expect(unusedNames).toContain('deadFn');
    expect(unusedNames).toContain('DeadType');
    expect(unusedNames).not.toContain('usedCjs');
    expect(unusedNames).toContain('deadCjs');
    expect(unusedNames).not.toContain('keptViaNamespaceReExport');
    expect(unusedNames).not.toContain('keptViaTypeofNamespace');
  });

  it('tracks side-effect imports, standalone require(), and dynamic import() in unreferencedFiles and importLinks', async () => {
    const { host, docs } = makeWorkspace({
      'src/app.ts': [
        "import './polyfills';",
        "require('./setup');",
        "export async function load() { return import('./lazy'); }",
      ].join('\n'),
      'src/polyfills.ts': 'export const poly = true;\n',
      'src/setup.ts': 'export const ready = true;\n',
      'src/lazy.ts': 'export function lazyRun() { return 42; }\n',
      'src/trulyOrphan.ts': 'export const x = 1;\n',
    }, ['src/app.ts']);

    const appDoc = docs.get('file:///ws/src/app.ts')!;
    expect(importLinks(appDoc).map((l) => l.specifier)).toEqual(['./polyfills', './setup', './lazy']);

    const res = await findWorkspaceUnused(host, { includeLocal: false });
    expect(res.unreferencedFiles.map((f) => f.file)).toEqual(['src/trulyOrphan.ts']);
    // Dynamic `import('./lazy')` and standalone `require('./setup')` conservatively keep exports live
    expect(res.unusedExports.map((e) => e.name)).not.toContain('lazyRun');
    expect(res.unusedExports.map((e) => e.name)).not.toContain('ready');
  });

  it('surfaces test-only exports and files only when ignoreTests is enabled', async () => {
    const { host } = makeWorkspace({
      'src/index.ts': "import { prodFn } from './lib';\nexport const out = prodFn();\n",
      'src/lib.ts': [
        'export function prodFn() { return 1; }',
        'export function testOnlyFn() { return 2; }',
      ].join('\n'),
      'src/testOnlyFile.ts': 'export const fixture = 123;\n',
      'src/lib.test.ts': [
        "import { testOnlyFn } from './lib';",
        "import { fixture } from './testOnlyFile';",
        'testOnlyFn(); console.log(fixture);',
      ].join('\n'),
    }, ['src/index.ts']);

    const defaultRes = await findWorkspaceUnused(host, { includeLocal: false });
    expect(defaultRes.unusedExports.map((e) => e.name)).not.toContain('testOnlyFn');
    expect(defaultRes.unreferencedFiles.map((f) => f.file)).not.toContain('src/testOnlyFile.ts');

    const strictRes = await findWorkspaceUnused(host, { includeLocal: false, ignoreTests: true });
    const testExp = strictRes.unusedExports.find((e) => e.name === 'testOnlyFn');
    expect(testExp).toBeDefined();
    expect(testExp?.usedOnlyInTests).toBe(true);
    expect(strictRes.unusedExports.map((e) => e.name)).not.toContain('prodFn');

    const testFile = strictRes.unreferencedFiles.find((f) => f.file === 'src/testOnlyFile.ts');
    expect(testFile).toBeDefined();
    expect(testFile?.usedOnlyInTests).toBe(true);
  });
});
