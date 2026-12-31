# OpenJS

[![Marketplace version](https://vsmarketplacebadges.dev/version-short/WilliamSmithE.openjs.svg)](https://marketplace.visualstudio.com/items?itemName=WilliamSmithE.openjs)
[![Installs](https://vsmarketplacebadges.dev/installs-short/WilliamSmithE.openjs.svg)](https://marketplace.visualstudio.com/items?itemName=WilliamSmithE.openjs)
[![Rating](https://vsmarketplacebadges.dev/rating-short/WilliamSmithE.openjs.svg)](https://marketplace.visualstudio.com/items?itemName=WilliamSmithE.openjs&ssr=false#review-details)
[![CI](https://github.com/WilliamSmithEdward/OpenJS-VSCode/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/WilliamSmithEdward/OpenJS-VSCode/actions/workflows/ci.yml)
[![Security](https://github.com/WilliamSmithEdward/OpenJS-VSCode/actions/workflows/security.yml/badge.svg?branch=main)](https://github.com/WilliamSmithEdward/OpenJS-VSCode/actions/workflows/security.yml)
[![Malware scan](https://github.com/WilliamSmithEdward/OpenJS-VSCode/actions/workflows/malware-scan.yml/badge.svg?branch=main)](https://github.com/WilliamSmithEdward/OpenJS-VSCode/actions/workflows/malware-scan.yml)
[![OpenSSF Scorecard](https://api.scorecard.dev/projects/github.com/WilliamSmithEdward/OpenJS-VSCode/badge)](https://scorecard.dev/viewer/?uri=github.com/WilliamSmithEdward/OpenJS-VSCode)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](https://github.com/WilliamSmithEdward/OpenJS-VSCode/blob/main/LICENSE)

Fast, MIT-licensed JavaScript and TypeScript language intelligence, step
debugging, testing, and profiling for VS Code, with zero third-party runtime
dependencies, no account, no telemetry, and no paid tier.

## Features

- **Editing & Navigation**: Completion (members, locals, imports, globals,
  auto-imports, keywords), Visual Studio Quick Info hovers (JSDoc/TSDoc
  `Parameters:`, `Returns:`, `Exceptions:`, inherited doc fallback, and
  MDN/Node.js docs links), signature help, full and range semantic tokens,
  double-click inlay hints (`parameterNames`, `variableTypes`, `returnTypes`),
  Go to Definition / Declaration / Type Definition / Implementation, Type
  Hierarchy, Call Hierarchy, Find All References (Bloom-filter accelerated),
  Read/Write Document Highlights, Outline, fuzzy Workspace Symbols, CodeLens
  (references, implementations, overrides), Document Links, Copy Qualified
  Name, Show Dependencies / Dependants, Folding, Smart Select, and TODO
  comment highlights.
- **Diagnostics & Refactorings**: ES2025 + TypeScript + JSX/TSX + `.d.ts`
  syntax and compile-time checks, ES target version checks (`tsconfig.json`
  `target` or `openjs.js.target`), conservative semantic diagnostics
  (`unused-import`, `unused-variable`, `unused-declaration`,
  `unused-private-member`, `unreachable`, `duplicate-key`,
  `self-compare`, `deprecated`, `too-few-arguments`, `too-many-arguments` with
  `// openjs-ignore` and per-rule severity overrides), **Find Unused & Dead
  Code** workspace audit, Organize Imports, Fix
  All, Auto-Import, Generate JSDoc, Generate Constructor, Implement Interface
  Members, Inline Constant, Extract to Constant, Paste with Imports,
  Move/Rename File import updates, and cross-file Rename.
- **Formatting & External Analyzers**: Built-in token-verified whitespace
  formatter (document, range, on-type, and **Format JS/TS Files...** for a
  folder) plus optional Prettier and Biome stdin formatting and external
  analyzer integration for ESLint, Biome, Oxlint, and `tsc` (trusted
  workspaces only).
- **Packaging, Stubs & Settings**: Bundled zero-dependency ES2025, DOM/Web, and
  Node.js `.d.ts` stubs, `tsconfig.json`/`jsconfig.json` `baseUrl`/`paths`
  resolution, `node_modules/@types/*` and direct-dependency `.d.ts` indexing,
  `package.json` `scripts` Run CodeLenses and installed dependency version
  hovers, Launchpad sidebar + Welcome Walkthrough, and a native-themed
  **OpenJS Settings** webview page.
- **Testing, Debugging & Profiling**: Vitest, Jest, and built-in `node --test`
  Test Explorer + Go to Test (with starter test scaffolding), zero-dependency
  inline V8 Inspector Protocol (CDP) step debugger (`launch` and `attach`,
  conditional breakpoints, hit counts, logpoints, exception breakpoints,
  `skipFiles` blackboxing, Inline Values, `setVariable`, scopes, expandable
  variables, evaluate), and V8 `--cpu-prof` (`.cpuprofile`) profiler view with
  expandable caller tree and inline hot-line editor costs.
- **Frameworks**: Express / Fastify / Hono HTTP route keys and `process.env`
  environment variable key extraction.
- **Built-in MCP Server**: Zero-dependency loopback Streamable HTTP MCP server
  (`vscode.lm.registerMcpServerDefinitionProvider`, VS Code 1.101+) exposing
  12 read-only code intelligence tools (workspace summary, symbol search and
  file outline, symbol info/JSDoc, definitions/overrides/implementations,
  cross-file references, live diagnostics, call hierarchy, type hierarchy,
  module graph, test discovery, dry-run rename preview, and workspace
  unused/dead-code analysis) directly from the live workspace index. Controlled
  by `openjs.mcp.enabled`.

## Performance

Verified across **50 major open-source JS/TS repositories** (**214,759 files,
612.54 MB, 596,344 symbols**, zero crashes; full table in
[docs/corpus-runs.md](docs/corpus-runs.md)):

| Project        |  Files |     Size | Hover p99 | Completion p99 | Parse p99 | Check p99 |
| -------------- | -----: | -------: | --------: | -------------: | --------: | --------: |
| Express        |    142 |  0.56 MB |  0.307 ms |       0.346 ms |   4.26 ms |   0.74 ms |
| Fastify        |    300 |  2.22 MB |  0.061 ms |       0.435 ms |   4.75 ms |   2.05 ms |
| Zod            |    525 |  3.58 MB |  0.021 ms |       0.550 ms |   5.19 ms |   3.09 ms |
| Three.js       |  1,772 | 17.43 MB |  0.013 ms |       0.097 ms |   6.15 ms |   3.01 ms |
| NestJS         |  2,389 |  8.46 MB |  0.011 ms |       0.072 ms |   2.09 ms |   1.04 ms |
| Effect         |  3,503 | 47.19 MB |  0.022 ms |       0.989 ms |   6.29 ms |   2.84 ms |
| React          |  4,481 | 22.44 MB |  0.020 ms |       0.150 ms |   3.15 ms |   0.70 ms |
| Angular        |  7,351 | 41.27 MB |  0.025 ms |       0.334 ms |   2.24 ms |   1.27 ms |
| Vercel AI SDK  |  8,487 | 39.01 MB |  0.010 ms |       0.137 ms |   1.70 ms |   1.09 ms |
| Prisma         |  9,492 | 60.51 MB |  0.025 ms |       0.421 ms |   1.56 ms |   0.96 ms |
| Rollup         | 13,358 |  5.81 MB |  0.019 ms |       0.069 ms |   0.29 ms |   0.13 ms |
| Babel          | 19,288 | 10.16 MB |  0.065 ms |       0.134 ms |   0.37 ms |   0.38 ms |
| Next.js        | 26,583 | 66.63 MB |  0.011 ms |       0.460 ms |   0.97 ms |   0.63 ms |
| Material UI    | 28,605 | 28.21 MB |  0.008 ms |       0.132 ms |   0.38 ms |   0.21 ms |
| Webpack        | 35,722 | 31.59 MB |  0.037 ms |       0.123 ms |   0.34 ms |   0.25 ms |

## Avoiding Duplicate Results

VS Code ships with built-in JavaScript and TypeScript language features enabled
by default, which can produce duplicate Go to Definition entries, hovers,
completions, and references alongside OpenJS. To avoid collisions:

1. Open the **Extensions** view (`Ctrl+Shift+X`) and search
   `@builtin typescript-language-features`.
2. Click **Disable** (or **Disable (Workspace)**).
3. Keep the built-in **JavaScript** and **TypeScript Language Basics**
   extensions enabled so TextMate syntax highlighting continues to work.

## Developing

    npm install
    npm run check             type check, build, l10n check, unit tests
    npm run test:integration  real VS Code host integration suite
    npm run l10n              regenerate l10n/bundle.l10n.json
