/**
 * V8 CPU Profile (`.cpuprofile` JSON) parser.
 *
 * Computes self time, inclusive time, sample hit counts, and callers per
 * function for the OpenJS Profile view and inline hot-line editor decorations.
 */

export interface RawCpuProfile {
  nodes: {
    id: number;
    callFrame: {
      functionName: string;
      scriptId: string;
      url: string;
      lineNumber: number;
      columnNumber: number;
    };
    hitCount?: number;
    children?: number[];
  }[];
  startTime: number;
  endTime: number;
  samples?: number[];
  timeDeltas?: number[];
}

export interface CallerEntry {
  name: string;
  file: string;
  line: number;
  us: number;
}

export interface ProfileEntry {
  key: string;
  name: string;
  file: string;
  line: number; // 1-based
  selfUs: number;
  inclusiveUs: number;
  hits: number;
  callers: CallerEntry[];
}

export interface ParsedProfile {
  totalUs: number;
  entries: ProfileEntry[];
}

export function parseCpuProfile(jsonText: string): ParsedProfile | undefined {
  try {
    const raw = JSON.parse(jsonText) as RawCpuProfile;
    if (!Array.isArray(raw.nodes)) return undefined;

    const byId = new Map(raw.nodes.map((n) => [n.id, n]));
    const parentOf = new Map<number, number>();
    for (const n of raw.nodes) {
      for (const childId of n.children ?? []) {
        parentOf.set(childId, n.id);
      }
    }

    const selfTime = new Map<number, number>();
    const hitsMap = new Map<number, number>();
    let totalUs = 0;

    if (raw.samples && raw.timeDeltas && raw.samples.length === raw.timeDeltas.length) {
      for (let i = 0; i < raw.samples.length; i++) {
        const id = raw.samples[i];
        const dt = Math.max(0, raw.timeDeltas[i] ?? 0);
        selfTime.set(id, (selfTime.get(id) ?? 0) + dt);
        hitsMap.set(id, (hitsMap.get(id) ?? 0) + 1);
        totalUs += dt;
      }
    } else {
      for (const n of raw.nodes) {
        const hits = n.hitCount ?? 0;
        if (hits > 0) {
          selfTime.set(n.id, hits * 1000);
          hitsMap.set(n.id, hits);
          totalUs += hits * 1000;
        }
      }
    }

    // Aggregate inclusive time by walking up parent pointers (reusing one Set to avoid per-node allocations)
    const inclusiveTime = new Map<number, number>();
    const visited = new Set<number>();
    for (const [id, dt] of selfTime.entries()) {
      let cur: number | undefined = id;
      visited.clear();
      while (cur !== undefined && !visited.has(cur)) {
        visited.add(cur);
        inclusiveTime.set(cur, (inclusiveTime.get(cur) ?? 0) + dt);
        cur = parentOf.get(cur);
      }
    }

    // Merge by function+file+line and collect direct callers
    const merged = new Map<string, ProfileEntry>();
    for (const n of raw.nodes) {
      const cf = n.callFrame;
      if (!cf.url || cf.functionName === '(root)' || cf.functionName === '(idle)' || cf.functionName === '(program)') {
        continue;
      }
      const line = Math.max(1, (cf.lineNumber ?? 0) + 1);
      const name = cf.functionName || '(anonymous)';
      const key = `${cf.url}:${line}:${name}`;
      const existing = merged.get(key);
      const sUs = selfTime.get(n.id) ?? 0;
      const iUs = inclusiveTime.get(n.id) ?? 0;
      const hits = hitsMap.get(n.id) ?? 0;
      let entry = existing;
      if (entry) {
        entry.selfUs += sUs;
        entry.inclusiveUs += iUs;
        entry.hits += hits;
      } else if (sUs > 0 || iUs > 0) {
        entry = { key, name, file: cf.url, line, selfUs: sUs, inclusiveUs: iUs, hits, callers: [] };
        merged.set(key, entry);
      }
      if (entry && iUs > 0) {
        const parentId = parentOf.get(n.id);
        const parent = parentId !== undefined ? byId.get(parentId) : undefined;
        if (parent?.callFrame.url && parent.callFrame.functionName !== '(root)') {
          const cName = parent.callFrame.functionName || '(anonymous)';
          const cLine = Math.max(1, (parent.callFrame.lineNumber ?? 0) + 1);
          const prev = entry.callers.find((c) => c.name === cName && c.file === parent.callFrame.url && c.line === cLine);
          if (prev) prev.us += iUs;
          else entry.callers.push({ name: cName, file: parent.callFrame.url, line: cLine, us: iUs });
        }
      }
    }

    for (const e of merged.values()) {
      e.callers.sort((a, b) => b.us - a.us);
    }

    const entries = [...merged.values()].sort((a, b) => b.selfUs - a.selfUs);
    return { totalUs: totalUs || Math.max(1, (raw.endTime ?? 0) - (raw.startTime ?? 0)), entries };
  } catch {
    return undefined;
  }
}

export function formatMicros(us: number): string {
  if (us >= 1_000_000) return `${(us / 1_000_000).toFixed(2)} s`;
  if (us >= 1_000) return `${(us / 1_000).toFixed(1)} ms`;
  return `${Math.round(us)} us`;
}
