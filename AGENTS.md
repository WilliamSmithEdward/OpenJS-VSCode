# Notes for agents

OpenJS is a VS Code extension for JavaScript and TypeScript as general languages,
MIT licensed, with zero third-party runtime dependencies.

## Rules that do not bend

- **Never name another JS/TS extension**, in code, comments, commits, docs or
  the marketplace listing. Their features are fair to study; their names,
  source and documentation text do not appear here.
- **No third-party code at run time.** The lexer, parser, type analyzer,
  formatter, debugger adapter and ES/DOM/Node stubs are built for this project.
  Build and test tooling is exempt.
- **More code is a liability.** Add a mechanism once and drive it from data:
  the AST walker is generic (`eachChild`, `children`, `walk`, `pathAt`), every
  name lookup goes through `Service.resolve`, and tools/launchpad/settings are
  table-driven.
- **Say nothing rather than guess.** An unresolved name gets no hover, no
  definition and no diagnostic. A false warning is worse than a missing one.
- **Speed has budgets.** Interactive operations: <16 ms p99 (<100 ms max).
  File-wide operations: <50 ms p99 (<1 s max). Cold indexing: >20 MB/s.
  1 to 2 MB generated file end-to-end: <1 s. No walk may be quadratic in file length.
- **Confirm a package exists before adding it**, and pin it exactly.

## Commands

    npm run check             type check, build, l10n check, unit tests (the gate)
    npm test                  unit tests only (vitest, src/core/*.test.ts)
    npm run test:integration  builds, then drives a real VS Code
    npm run l10n              rewrites l10n/bundle.l10n.json from src/
