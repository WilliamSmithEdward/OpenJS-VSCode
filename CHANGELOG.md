# Changelog

## 1.0.1

- **CodeLens & Stimulus References**: Emit `references` CodeLenses above class and interface methods and properties, refresh CodeLenses automatically on index/config changes, distinguish `implements` vs `overrides` lenses, resolve anonymous default exports via module imports, and index Stimulus (`data-controller` / `data-action`) template references across HTML, Blade, ERB, Twig, Handlebars, Nunjucks, Vue, and Svelte templates.
- **Sidebar & UI Parity**: Collapse Launchpad groups by default with persistent group IDs, add `npm` Launchpad group (`Install`, `Update`, `Run Script...`), add untrusted-workspace status/action indicators, add JS/TS Target and Index Language Status items, add Explorer context menu actions (`Run`, `Debug`, `Profile`, `Open V8 CPU Profile...`), and add `Reload Profile` and Collapse All to the Profile view.
- **Built-in Stub Descriptions**: Added concise one-line JSDoc descriptions for every built-in class, interface, method, property, constant, and function across `stubs/es.d.ts`, `stubs/dom.d.ts`, and `stubs/node.d.ts` so Quick Info hovers always describe built-in symbols.
- **Reliability**: Raised Vitest timeout for the daily 200,000-run `fast-check` fuzzing suite.

## 1.0.0

- Initial release of **OpenJS**, a zero-dependency JavaScript, TypeScript, JSX, TSX, and `.d.ts` language extension for VS Code.
- **Language Intelligence**: Visual Studio Quick Info hovers (with inherited docs and MDN/Node links), prefix-bucketed completion with auto-imports, signature help, full and range semantic tokens, double-click inlay hints, Go to Definition / Declaration / Type Definition / Implementation, Type Hierarchy, Call Hierarchy, Bloom-filter Find All References, Read/Write Document Highlights, Outline, fuzzy Workspace Symbols, CodeLens, Document Links, Copy Qualified Name, Dependency Graph, Folding, Smart Select, and TODO highlights.
- **Diagnostics, Refactorings & Formatting**: ES2025 + TypeScript + JSX/TSX syntax and compile-time checks, ES target version checks, conservative semantic diagnostics (`// openjs-ignore` + per-rule severities), Organize Imports, Fix All, Auto-Import, Generate JSDoc, Generate Constructor, Implement Interface Members, Inline Constant, Extract to Constant, Paste with Imports, Move/Rename File import updates, cross-file Rename, token-verified document/range/on-type/folder formatting, and optional ESLint, Biome, Oxlint, `tsc`, and Prettier integration.
- **Testing, Debugging & Profiling**: Vitest, Jest, and `node --test` Test Explorer + Go to Test, zero-dependency inline V8 CDP step debugger (conditional breakpoints, hit counts, logpoints, `skipFiles` blackboxing, Inline Values, `setVariable`), and V8 `.cpuprofile` profiler view with expandable caller tree and inline hot-line editor costs.
- **Packaging, Stubs & UI**: Bundled ES2025, DOM/Web, and Node.js `.d.ts` stubs, `tsconfig.json`/`jsconfig.json` resolution, `@types/*` and direct-dependency `.d.ts` indexing, `package.json` script CodeLenses and version hovers, Launchpad sidebar, Welcome Walkthrough, and native-themed OpenJS Settings webview.
- Verified across 50 major open-source JS/TS repositories (214,759 files, 612.54 MB, 596,344 symbols, 0 crashes).
