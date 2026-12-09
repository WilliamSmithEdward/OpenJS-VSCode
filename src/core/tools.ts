/**
 * Pure output parsers for external JS/TS analyzers: ESLint, Biome, Oxlint, and `tsc`.
 */

export interface ExternalDiagnostic {
  file: string;
  line: number; // 0-based
  column: number; // 0-based
  endLine?: number;
  endColumn?: number;
  message: string;
  code?: string;
  severity: 'error' | 'warning' | 'information';
  source: string;
}

export function parseEslintJson(stdout: string): ExternalDiagnostic[] {
  try {
    const reports = JSON.parse(stdout) as {
      filePath: string;
      messages: { line?: number; column?: number; endLine?: number; endColumn?: number; message: string; ruleId?: string; severity: number }[];
    }[];
    const out: ExternalDiagnostic[] = [];
    for (const rep of reports) {
      for (const m of rep.messages ?? []) {
        out.push({
          file: rep.filePath,
          line: Math.max(0, (m.line ?? 1) - 1),
          column: Math.max(0, (m.column ?? 1) - 1),
          endLine: m.endLine ? Math.max(0, m.endLine - 1) : undefined,
          endColumn: m.endColumn ? Math.max(0, m.endColumn - 1) : undefined,
          message: m.message,
          code: m.ruleId ?? undefined,
          severity: m.severity >= 2 ? 'error' : 'warning',
          source: 'ESLint',
        });
      }
    }
    return out;
  } catch {
    return [];
  }
}

export function parseOxlintJson(stdout: string): ExternalDiagnostic[] {
  try {
    const parsed = JSON.parse(stdout) as {
      diagnostics?: {
        message: string;
        code?: string;
        severity?: string;
        filename?: string;
        labels?: { span?: { line?: number; column?: number } }[];
      }[];
    };
    const out: ExternalDiagnostic[] = [];
    for (const d of parsed.diagnostics ?? []) {
      const span = d.labels?.[0]?.span;
      out.push({
        file: d.filename ?? '',
        line: Math.max(0, (span?.line ?? 1) - 1),
        column: Math.max(0, (span?.column ?? 1) - 1),
        message: d.message,
        code: d.code,
        severity: d.severity === 'error' ? 'error' : 'warning',
        source: 'Oxlint',
      });
    }
    return out;
  } catch {
    return [];
  }
}

export function parseBiomeJson(stdout: string): ExternalDiagnostic[] {
  try {
    const parsed = JSON.parse(stdout) as {
      diagnostics?: {
        category?: string;
        severity?: string;
        description?: string;
        location?: { path?: { file?: string }; span?: [number, number] };
      }[];
    };
    const out: ExternalDiagnostic[] = [];
    for (const d of parsed.diagnostics ?? []) {
      out.push({
        file: d.location?.path?.file ?? '',
        line: 0,
        column: 0,
        message: d.description ?? d.category ?? 'Biome diagnostic',
        code: d.category,
        severity: d.severity === 'error' ? 'error' : 'warning',
        source: 'Biome',
      });
    }
    return out;
  } catch {
    return [];
  }
}

export function parseTscOutput(stdout: string): ExternalDiagnostic[] {
  const out: ExternalDiagnostic[] = [];
  const re = /^(.+?)\((\d+),(\d+)\):\s+(error|warning)\s+(TS\d+):\s+(.+)$/gm;
  let m: RegExpExecArray | null;
  while ((m = re.exec(stdout)) !== null) {
    out.push({
      file: m[1].trim(),
      line: Math.max(0, Number(m[2]) - 1),
      column: Math.max(0, Number(m[3]) - 1),
      severity: m[4] === 'error' ? 'error' : 'warning',
      code: m[5],
      message: m[6].trim(),
      source: 'tsc',
    });
  }
  return out;
}
