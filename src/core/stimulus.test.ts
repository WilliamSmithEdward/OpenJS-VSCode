import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { Index } from './index';
import { openDoc, Service } from './service';
import { scanStimulusTemplate } from './stimulus';

describe('Stimulus controller synthesized properties', () => {
  it('completes and hovers static targets, static values, static classes, and this.element with DOM types', () => {
    const index = new Index();
    const domSrc = readFileSync(join(__dirname, '..', '..', 'stubs', 'dom.d.ts'), 'utf8');
    index.set(openDoc('file:///stubs/dom.d.ts', domSrc, 'dom.d.ts', '').info);

    const src = `
      import { Controller } from "@hotwired/stimulus";
      export default class extends Controller {
        static targets = ["output", "name"];
        static values = { url: String, count: { type: Number, default: 0 } };
        static classes = ["loading"];
        greet() {
          this.;
        }
        render() {
          this.outputTarget.;
        }
      }
    `;
    const doc = openDoc('file:///app/javascript/controllers/hello_controller.js', src, 'app/javascript/controllers/hello_controller.js', 'app/javascript/controllers/hello_controller');
    index.set(doc.info);
    const service = new Service(index);

    const thisOff = src.indexOf('this.') + 'this.'.length;
    const thisItems = service.complete(doc, thisOff).map((c) => c.label);
    expect(thisItems).toContain('element');
    expect(thisItems).toContain('outputTarget');
    expect(thisItems).toContain('outputTargets');
    expect(thisItems).toContain('hasOutputTarget');
    expect(thisItems).toContain('urlValue');
    expect(thisItems).toContain('hasUrlValue');
    expect(thisItems).toContain('countValue');
    expect(thisItems).toContain('loadingClass');
    expect(thisItems).toContain('loadingClasses');
    expect(thisItems).toContain('hasLoadingClass');

    const domOff = src.indexOf('this.outputTarget.') + 'this.outputTarget.'.length;
    const domItems = service.complete(doc, domOff).map((c) => c.label);
    expect(domItems).toContain('textContent');
    expect(domItems).toContain('addEventListener');
  });

  it('scans data-<controller>-target attributes in templates', () => {
    const html = `<div data-controller="hello"><span data-hello-target="output name"></span></div>`;
    const refs = scanStimulusTemplate(html);
    expect(refs.filter((r) => r.kind === 'target').map((r) => `${r.controller}:${r.target}`)).toEqual([
      'hello:output',
      'hello:name',
    ]);
  });
});
