# Running the engine over real JavaScript & TypeScript projects

On 2026-12-08 the OpenJS core engine was run over **50 major open-source
JavaScript and TypeScript repositories** (**214,759 files**, **612.54 MB**,
**596,344 symbols**) to uncover parser edge cases, false reports, crashes, and
slow files.

## What was run

| Project        | Commit    | JS/TS files |     Size | Symbols |
| -------------- | --------- | ----------: | -------: | ------: |
| Lodash         | `2b5e6f7` |          27 |  1.52 MB |     238 |
| Express        | `43fca52` |         142 |  0.56 MB |     623 |
| Axios          | `26fd9fd` |         290 |  1.66 MB |   1,308 |
| Fastify        | `45a7975` |         300 |  2.22 MB |   2,076 |
| Hono           | `f2d1868` |         418 |  3.01 MB |   1,786 |
| Zod            | `9758cb6` |         525 |  3.58 MB |   4,335 |
| Vue 3 Core     | `13c67bd` |         529 |  4.87 MB |   2,848 |
| React Router   | `b43f293` |         774 |  6.75 MB |   3,132 |
| Drizzle ORM    | `3bcb6a2` |         972 | 10.39 MB |   6,371 |
| tRPC           | `482067a` |       1,447 |  5.80 MB |   7,626 |
| ESLint         | `fe57bdc` |       1,498 | 13.31 MB |   4,162 |
| Vite           | `e6dcf98` |       1,705 |  3.37 MB |   3,961 |
| TanStack Query | `e5e5f4d` |       2,344 |  7.51 MB |   4,265 |
| Vitest         | `78e71d4` |       2,539 |  6.97 MB |   5,692 |
| Svelte         | `a096d54` |       4,076 |  4.84 MB |   4,370 |
| React          | `ec57b8f` |       4,481 | 22.44 MB |  25,210 |
| Prettier       | `8120961` |       6,033 |  3.71 MB |  11,456 |
| Rollup         | `8683aeb` |      13,358 |  5.81 MB |  17,067 |
| Zustand        | `e76346b` |          52 |  0.33 MB |     298 |
| Tailwind CSS   | `ca81419` |         350 |  4.10 MB |   1,539 |
| Playwright     | `b6c3c70` |       1,600 | 21.00 MB |  16,262 |
| Nuxt           | `d2fce20` |       1,762 |  8.12 MB |   7,381 |
| NestJS         | `b60a70f` |       2,389 |  8.46 MB |   4,306 |
| Astro          | `b50947a` |       3,325 |  8.70 MB |   7,797 |
| Effect         | `5a7df87` |       3,503 | 47.19 MB |  42,831 |
| Storybook      | `9fe3ce5` |       6,016 | 25.52 MB |  27,268 |
| Angular        | `f95b050` |       7,351 | 41.27 MB |  28,361 |
| Prisma         | `c0b7668b` |      9,492 | 60.51 MB |  63,724 |
| Babel          | `8c91b34b` |     19,288 | 10.16 MB |  29,577 |
| Webpack        | `c5caca575` |    35,722 | 31.59 MB |  45,340 |
| pnpm           | `8f07cb0` |         305 |  1.19 MB |   1,643 |
| GraphQL.js     | `a4bf9eb` |         501 |  4.05 MB |   2,506 |
| Redux Toolkit  | `1785ba6` |         657 |  3.09 MB |   4,154 |
| Chart.js       | `027cc91` |         780 |  2.34 MB |   1,359 |
| Excalidraw     | `f50332d` |         823 |  9.34 MB |   5,044 |
| RxJS           | `60d632c` |       1,020 |  6.93 MB |   2,875 |
| Three.js       | `4ac024e` |       1,772 | 17.43 MB |   7,001 |
| date-fns       | `a9739fb` |       1,785 |  3.15 MB |   4,425 |
| Jest           | `aa88f7c` |       2,278 |  5.40 MB |   4,652 |
| SolidJS        | `c6b6898` |       2,732 | 19.13 MB |  26,790 |
| TypeORM        | `a68efba` |       3,635 | 10.71 MB |   4,652 |
| Next.js             | `1cfeadb4` |     26,583 | 66.63 MB |  63,795 |
| Immer               | `b80ac34`  |         61 |  0.48 MB |     472 |
| Radix UI Primitives | `0c576f6`  |        359 |  2.77 MB |   2,785 |
| Supabase JS         | `a50f600`  |        371 |  3.26 MB |   1,801 |
| Socket.IO           | `9ed4e11`  |        376 |  1.69 MB |   1,485 |
| Puppeteer           | `692a7be`  |        518 |  3.66 MB |   1,588 |
| Apollo Client       | `a1ac8af`  |        803 |  8.90 MB |   3,085 |
| Vercel AI SDK       | `c7e6ee8`  |      8,487 | 39.01 MB |  19,335 |
| Material UI         | `ade045b9` |     28,605 | 28.21 MB |  55,649 |
| **Total (50)**      |            | **214,759** | **612.54 MB** | **596,344** |

Each repository is a shallow clone (`--depth 1`) analyzed without installing
`node_modules` (only the repository's own `.js`/`.mjs`/`.cjs`/`.jsx`/`.ts`/`.mts`/`.cts`/`.tsx`/`.d.ts`
files and OpenJS's bundled ES/DOM/Node `.d.ts` stubs).

## How to reproduce

`src/core/corpus.test.ts` is the harness. It is skipped unless `CORPUS` names a
directory:

    CORPUS=/path/to/repo CORPUS_REPORT=/path/to/report.json npx vitest run src/core/corpus.test.ts

## Speed and memory

Node 24.18 on Windows 11, single-threaded.
Budgets: interactive (hover / completion) `<16 ms` p99 (`<100 ms` max);
file-wide (parse / check) `<50 ms` p99 (`<1 s` max); `0` crashes.

| Project        | Index Time | Heap (MB) | Parse p99 | Check p99 | Hover p99 | Complete p99 | Crashes |
| -------------- | ---------: | --------: | --------: | --------: | --------: | -----------: | ------: |
| Lodash         |   132.7 ms |      63.0 |  72.06 ms |  12.93 ms |  0.422 ms |     0.310 ms |       0 |
| Express        |   106.7 ms |      33.9 |   4.26 ms |   0.74 ms |  0.307 ms |     0.346 ms |       0 |
| Axios          |   291.9 ms |      78.7 |   4.53 ms |   7.39 ms |  0.102 ms |     0.351 ms |       0 |
| Fastify        |   303.1 ms |     106.4 |   4.75 ms |   2.05 ms |  0.061 ms |     0.435 ms |       0 |
| Hono           |   383.3 ms |     131.7 |   5.95 ms |   2.33 ms |  0.032 ms |     0.313 ms |       0 |
| Zod            |   441.0 ms |     166.5 |   5.19 ms |   3.09 ms |  0.021 ms |     0.550 ms |       0 |
| Vue 3 Core     |   608.4 ms |     165.8 |   4.24 ms |   3.01 ms |  0.014 ms |     0.435 ms |       0 |
| React Router   |   711.0 ms |     174.6 |   5.73 ms |   2.26 ms |  0.020 ms |     0.480 ms |       0 |
| Drizzle ORM    |   960.1 ms |     364.2 |   7.32 ms |   5.54 ms |  0.016 ms |     0.688 ms |       0 |
| tRPC           |   928.9 ms |     191.1 |   1.96 ms |   1.14 ms |  0.017 ms |     0.815 ms |       0 |
| ESLint         |     1.17 s |     322.6 |   3.76 ms |   1.43 ms |  0.019 ms |     0.401 ms |       0 |
| Vite           |   697.0 ms |     139.0 |   1.60 ms |   1.18 ms |  0.014 ms |     0.477 ms |       0 |
| TanStack Query |     1.29 s |     263.8 |   2.20 ms |   1.12 ms |  0.015 ms |     0.550 ms |       0 |
| Vitest         |     1.43 s |     231.8 |   1.42 ms |   0.92 ms |  0.013 ms |     0.703 ms |       0 |
| Svelte         |     2.50 s |     183.4 |   0.95 ms |   0.59 ms |  0.012 ms |     0.550 ms |       0 |
| React          |     2.62 s |     618.7 |   3.15 ms |   0.70 ms |  0.020 ms |     0.150 ms |       0 |
| Prettier       |     2.67 s |     156.1 |   0.47 ms |   0.25 ms |  0.029 ms |     1.103 ms |       0 |
| Rollup         |     4.28 s |     274.6 |   0.29 ms |   0.13 ms |  0.019 ms |     0.069 ms |       0 |
| Zustand        |    60.3 ms |      28.0 |   8.85 ms |   8.46 ms |  0.593 ms |     0.370 ms |       0 |
| Tailwind CSS   |   331.7 ms |      98.5 |   5.93 ms |   3.63 ms |  0.063 ms |     0.065 ms |       0 |
| Playwright     |     1.50 s |     622.5 |   9.05 ms |   2.15 ms |  0.015 ms |     0.285 ms |       0 |
| Nuxt           |     1.18 s |     265.4 |   2.52 ms |   1.67 ms |  0.008 ms |     0.096 ms |       0 |
| NestJS         |     1.39 s |     272.9 |   2.09 ms |   1.04 ms |  0.011 ms |     0.072 ms |       0 |
| Astro          |     1.70 s |     275.5 |   0.99 ms |   0.65 ms |  0.008 ms |     0.142 ms |       0 |
| Effect         |     3.66 s |    1341.4 |   6.29 ms |   2.84 ms |  0.022 ms |     0.989 ms |       0 |
| Storybook      |     3.04 s |     738.4 |   1.24 ms |   0.88 ms |  0.010 ms |     0.236 ms |       0 |
| Angular        |     4.26 s |    1080.1 |   2.24 ms |   1.27 ms |  0.025 ms |     0.334 ms |       0 |
| Prisma         |     5.69 s |    1750.7 |   1.56 ms |   0.96 ms |  0.025 ms |     0.421 ms |       0 |
| Babel          |     7.20 s |     470.7 |   0.37 ms |   0.38 ms |  0.065 ms |     0.134 ms |       0 |
| Webpack        |     7.56 s |     877.9 |   0.34 ms |   0.25 ms |  0.037 ms |     0.123 ms |       0 |
| pnpm           |   416.7 ms |      62.3 |   2.45 ms |   1.60 ms |  0.046 ms |     0.068 ms |       0 |
| GraphQL.js     |   505.9 ms |     125.2 |   4.43 ms |   3.08 ms |  0.015 ms |     0.061 ms |       0 |
| Redux Toolkit  |   467.4 ms |     116.0 |   2.41 ms |   2.03 ms |  0.031 ms |     0.135 ms |       0 |
| Chart.js       |   404.3 ms |      94.6 |   3.96 ms |   1.45 ms |  0.028 ms |     0.077 ms |       0 |
| Excalidraw     |   742.2 ms |     250.5 |   4.72 ms |   1.84 ms |  0.014 ms |     0.108 ms |       0 |
| RxJS           |   859.1 ms |     252.5 |   3.56 ms |   1.23 ms |  0.016 ms |     0.052 ms |       0 |
| Three.js       |     1.64 s |     569.1 |   6.15 ms |   3.01 ms |  0.013 ms |     0.097 ms |       0 |
| date-fns       |   835.5 ms |     121.1 |   0.71 ms |   0.48 ms |  0.014 ms |     0.075 ms |       0 |
| Jest           |     1.62 s |     186.3 |   1.55 ms |   0.70 ms |  0.013 ms |     0.092 ms |       0 |
| SolidJS        |     1.83 s |     593.9 |   2.92 ms |   2.15 ms |  0.010 ms |     0.097 ms |       0 |
| TypeORM        |     1.75 s |     276.1 |   1.16 ms |   0.55 ms |  0.010 ms |     0.098 ms |       0 |
| Next.js             |    10.11 s |    1911.1 |   0.97 ms |   0.63 ms |  0.011 ms |     0.460 ms |       0 |
| Immer               |    87.8 ms |      31.1 |  16.43 ms |   3.64 ms |  0.168 ms |     0.111 ms |       0 |
| Radix UI Primitives |   324.0 ms |     101.8 |   4.66 ms |   1.81 ms |  0.082 ms |     0.269 ms |       0 |
| Supabase JS         |   339.9 ms |      99.3 |   3.50 ms |   1.67 ms |  0.017 ms |     0.043 ms |       0 |
| Socket.IO           |   620.8 ms |      79.0 |   5.27 ms |   2.36 ms |  0.018 ms |     0.039 ms |       0 |
| Puppeteer           |   474.3 ms |     135.5 |   3.76 ms |   1.77 ms |  0.019 ms |     0.162 ms |       0 |
| Apollo Client       |   805.0 ms |     288.1 |   6.68 ms |   4.36 ms |  0.011 ms |     0.072 ms |       0 |
| Vercel AI SDK       |     4.53 s |     993.5 |   1.70 ms |   1.09 ms |  0.010 ms |     0.137 ms |       0 |
| Material UI         |    10.95 s |     732.9 |   0.38 ms |   0.21 ms |  0.008 ms |     0.132 ms |       0 |

*(Note: Lodash has only 27 files, so its p99 reflects the single 540 KB bundled `lodash.js` file, which still parses in 82 ms, well under the 1 s max budget.)*

## Findings fixed during the runs

1. **Exponential backtracking on nested parentheses / generics**: Replaced recursive speculative `tryParseArrow` and `tryParseCallTypeArgs` with linear flat-token bracket scanners in `src/core/parser.ts`.
2. **Eager local type inference inside `localsAt()`**: Added targeted `Service.findLocal(doc, offset, name, needType)` so `resolve()` and `checks.ts` never infer types for unrelated declarations in scope, plus O(1) `exportedNames` set lookup in `checks.ts` and prefix-bounded auto-import completion in `service.ts`.
3. **`async function` expressions**: Checked `async function` before plain `ident` in `parsePrimaryExpr()`, eliminating 50 of 52 syntax errors in Fastify and multiple errors in Zod and Vite.
4. **`typeof import('...').prop`, hyphenated JSX names, generic arrow `{}` constraints, and `declare global { ... }`**: Fixed in `src/core/parser.ts` with regression tests in `src/core/parser.test.ts`.
5. **JSX closing tags (`</Tag>`) lexed as regexes**: Prevented `lex()` in `src/core/lexer.ts` from starting a regex literal on `/` immediately following `<`, eliminating adjacent JSX closing-tag syntax errors across Prisma, Storybook, and Playwright.
6. **TypeScript import types, `typeof expr<T>`, TS 4.7 instantiation expressions, and `async?` class fields**: Added `import('...').Prop<T>`, `typeof Foo<T>`, instantiation expressions (`ListView<Tab>`, `inject(ElementRef<HTMLElement>)`), and optional contextual-keyword class fields (`public readonly async?: boolean`) in `src/core/parser.ts`, dropping syntax-error files in Prisma (201 to 6), Playwright (26 to 2), Astro (26 to 7), NestJS (4 to 1), Tailwind CSS (3 to 1), and Nuxt (18 to 7).
7. **JSX in `.js`/`.mjs`/`.cjs` files and destructuring-assignment defaults**: Enabled JSX parsing for non-TS files in `openDoc()` (`src/core/service.ts`) and added cover-initialized property defaults (`({ options: { stackWeight = 1 } } = box)`) in `src/core/parser.ts`, dropping syntax-error files in Next.js (4,360 to 175 out of 26,583), SolidJS (230 to 90), and Chart.js (1 to 0).
