import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { Index } from './index';
import { openDoc, Service } from './service';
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
