# Security Policy

## Supported Versions

Security fixes are released for the latest `1.x` version of OpenJS.

## Reporting a Vulnerability

Please report security vulnerabilities privately through GitHub Security Advisories at
https://github.com/WilliamSmithEdward/OpenJS-VSCode/security/advisories/new
rather than opening a public issue.

## Trust Model

- OpenJS has **zero third-party runtime dependencies** and makes no network requests.
- In untrusted workspaces, all external process execution (Node.js runtime, debugger,
  Vitest/Jest/`node --test`, ESLint, Biome, Oxlint, `tsc`, Prettier, `package.json`
  scripts, and V8 `--cpu-prof`) is disabled while pure language intelligence remains
  available.
- Release `.vsix` artifacts are built in GitHub Actions and include a signed Sigstore
  provenance bundle (`openjs-<version>.sigstore.json`) on each GitHub Release.
