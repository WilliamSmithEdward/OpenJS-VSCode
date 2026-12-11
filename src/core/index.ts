/**
 * Workspace, bundled ES/DOM/Node stub, and `node_modules/@types` symbol index.
 *
 * Maintains O(1) module and FQN lookup, `.d.ts` stub precedence, iterative
 * cycle-safe inheritance/implements linearization, O(1) deprecated pre-filter,
 * and cached member/subtype maps invalidated cleanly on any file change.
 */
import type { FileInfo, FrameworkKeyKind, FrameworkKeyUse, Sym } from './symbols';
import { resolveSpecifierCandidates, type TsConfig } from './tsconfig';

export class Index {
  readonly files = new Map<string, FileInfo>();
  /** Normalized module key -> files providing it (`.d.ts` sorted before `.ts`/`.js`). */
  private readonly modules = new Map<string, FileInfo[]>();
  /** Fully-qualified symbol name -> declarations. */
  private readonly byFqn = new Map<string, Sym[]>();
  /** Short symbol name -> declarations (for workspace symbols, global lookup, auto-import). */
  private readonly byShort = new Map<string, Sym[]>();
  /** Cached inherited member list per class/interface FQN. */
  private readonly memberCache = new Map<string, Sym[]>();
  /** Cached direct subtypes per parent FQN/short name. */
  private children?: Map<string, Sym[]>;
  /** Framework keys (routes, events, env) by `kind:name`. */
  private readonly keyTable = new Map<string, { uri: string; use: FrameworkKeyUse }[]>();
  /** Reference count of deprecated symbols by short name (O(1) pre-filter for `checks.ts`). */
  private readonly deprecatedCounts = new Map<string, number>();
  /** Global `.d.ts` symbols bucketed by lower-cased first char for O(1) completion lookup. */
  private readonly globalsByChar = new Map<string, Sym[]>();
  /** Exported workspace symbols bucketed by lower-cased first char for O(1) auto-import completion. */
  private readonly exportsByChar = new Map<string, Sym[]>();
  /** `declare module 'spec'` symbols indexed by module prefix for O(1) completion lookup. */
  private readonly byModulePrefix = new Map<string, Sym[]>();
  /** Incremental top-level symbol count (O(1) read). */
  private _symbolCount = 0;
  /** Active project `tsconfig.json` / `jsconfig.json` settings. */
  tsconfig: TsConfig = {};

  get symbolCount(): number {
    return this._symbolCount;
  }

  globalCandidates(firstChar?: string): readonly Sym[] {
    if (firstChar) return this.globalsByChar.get(firstChar) ?? [];
    const out: Sym[] = [];
    for (const list of this.globalsByChar.values()) {
      for (const s of list) out.push(s);
    }
    return out;
  }

  exportCandidates(firstChar?: string): readonly Sym[] {
    if (firstChar) return this.exportsByChar.get(firstChar) ?? [];
    const out: Sym[] = [];
    for (const list of this.exportsByChar.values()) {
      for (const s of list) {
        out.push(s);
        if (out.length >= 200) return out;
      }
    }
    return out;
  }

  moduleExports(prefix: string): readonly Sym[] {
    return this.byModulePrefix.get(prefix) ?? [];
  }

  hasDeprecatedName(name: string): boolean {
    return this.deprecatedCounts.has(name);
  }

  keys(kind: FrameworkKeyKind, name: string): readonly { uri: string; use: FrameworkKeyUse }[] {
    return this.keyTable.get(`${kind}:${name}`) ?? [];
  }

  definedKeys(kind: FrameworkKeyKind): string[] {
    const out: string[] = [];
    for (const list of this.keyTable.values()) {
      if (list[0]?.use.kind === kind && list.some((e) => e.use.declares)) {
        out.push(list[0].use.name);
      }
    }
    return out;
  }

  set(info: FileInfo): void {
    this.delete(info.uri);
    this.memberCache.clear();
    this.children = undefined;
    this.files.set(info.uri, info);

    if (info.moduleKey) {
      const list = this.modules.get(info.moduleKey);
      if (list) {
        list.push(info);
        list.sort((a, b) => Number(b.isDts) - Number(a.isDts));
      } else {
        this.modules.set(info.moduleKey, [info]);
      }
    }

    const indexSym = (sym: Sym): void => {
      const fqnList = this.byFqn.get(sym.fqn);
      if (fqnList) fqnList.push(sym);
      else this.byFqn.set(sym.fqn, [sym]);

      const shortList = this.byShort.get(sym.name);
      if (shortList) shortList.push(sym);
      else this.byShort.set(sym.name, [sym]);

      if (sym.deprecated) {
        this.deprecatedCounts.set(sym.name, (this.deprecatedCounts.get(sym.name) ?? 0) + 1);
      }
      if (sym.members) {
        for (const m of sym.members) indexSym(m);
      }
    };

    for (const sym of info.symbols) {
      indexSym(sym);
      this._symbolCount++;
      const dot = sym.fqn.lastIndexOf('.');
      if (info.isDts && dot > 0) {
        const modPrefix = sym.fqn.slice(0, dot);
        const list = this.byModulePrefix.get(modPrefix);
        if (list) list.push(sym);
        else this.byModulePrefix.set(modPrefix, [sym]);
      }
      const ch = sym.name[0]?.toLowerCase();
      if (ch) {
        if (info.isDts && !sym.fqn.includes(':')) {
          const g = this.globalsByChar.get(ch);
          if (g) g.push(sym);
          else this.globalsByChar.set(ch, [sym]);
        } else if (sym.exported && !info.isDts && info.moduleKey) {
          const e = this.exportsByChar.get(ch);
          if (e) e.push(sym);
          else this.exportsByChar.set(ch, [sym]);
        }
      }
    }
    for (const use of info.keys) {
      const k = `${use.kind}:${use.name}`;
      const list = this.keyTable.get(k);
      if (list) list.push({ uri: info.uri, use });
      else this.keyTable.set(k, [{ uri: info.uri, use }]);
    }
  }

  delete(uri: string): void {
    const info = this.files.get(uri);
    if (!info) return;
    this.files.delete(uri);
    this.memberCache.clear();
    this.children = undefined;

    if (info.moduleKey) {
      const list = this.modules.get(info.moduleKey)?.filter((f) => f.uri !== uri);
      if (list?.length) this.modules.set(info.moduleKey, list);
      else this.modules.delete(info.moduleKey);
    }

    const seenFqn = new Set<string>();
    const seenShort = new Set<string>();
    const modPrefixes = new Set<string>();
    const globalChars = new Set<string>();
    const exportChars = new Set<string>();

    const removeSym = (sym: Sym): void => {
      if (!seenFqn.has(sym.fqn)) {
        seenFqn.add(sym.fqn);
        const fqnList = this.byFqn.get(sym.fqn)?.filter((s) => s.uri !== uri);
        if (fqnList?.length) this.byFqn.set(sym.fqn, fqnList);
        else this.byFqn.delete(sym.fqn);
      }

      if (!seenShort.has(sym.name)) {
        seenShort.add(sym.name);
        const shortList = this.byShort.get(sym.name)?.filter((s) => s.uri !== uri);
        if (shortList?.length) this.byShort.set(sym.name, shortList);
        else this.byShort.delete(sym.name);
      }

      if (sym.deprecated) {
        const nextCount = (this.deprecatedCounts.get(sym.name) ?? 1) - 1;
        if (nextCount > 0) this.deprecatedCounts.set(sym.name, nextCount);
        else this.deprecatedCounts.delete(sym.name);
      }
      if (sym.members) {
        for (const m of sym.members) removeSym(m);
      }
    };

    for (const sym of info.symbols) {
      removeSym(sym);
      this._symbolCount--;
      const dot = sym.fqn.lastIndexOf('.');
      if (info.isDts && dot > 0) {
        modPrefixes.add(sym.fqn.slice(0, dot));
      }
      const ch = sym.name[0]?.toLowerCase();
      if (ch) {
        if (info.isDts && !sym.fqn.includes(':')) globalChars.add(ch);
        else if (sym.exported && !info.isDts && info.moduleKey) exportChars.add(ch);
      }
    }
    for (const modPrefix of modPrefixes) {
      const list = this.byModulePrefix.get(modPrefix)?.filter((s) => s.uri !== uri);
      if (list?.length) this.byModulePrefix.set(modPrefix, list);
      else this.byModulePrefix.delete(modPrefix);
    }
    for (const ch of globalChars) {
      const g = this.globalsByChar.get(ch)?.filter((s) => s.uri !== uri);
      if (g?.length) this.globalsByChar.set(ch, g);
      else this.globalsByChar.delete(ch);
    }
    for (const ch of exportChars) {
      const e = this.exportsByChar.get(ch)?.filter((s) => s.uri !== uri);
      if (e?.length) this.exportsByChar.set(ch, e);
      else this.exportsByChar.delete(ch);
    }
    for (const key of new Set(info.keys.map((u) => `${u.kind}:${u.name}`))) {
      const rest = this.keyTable.get(key)?.filter((e) => e.uri !== uri);
      if (rest?.length) this.keyTable.set(key, rest);
      else this.keyTable.delete(key);
    }
  }

  moduleFiles(moduleKey: string): readonly FileInfo[] {
    return this.modules.get(moduleKey) ?? [];
  }

  /** Resolves an import specifier from a file to its indexed `FileInfo`s. */
  resolveModule(from: FileInfo, specifier: string): readonly FileInfo[] {
    for (const candidate of resolveSpecifierCandidates(from.relPath, specifier, this.tsconfig)) {
      const found = this.modules.get(candidate);
      if (found?.length) return found;
    }
    return [];
  }

  findFqn(fqn: string): readonly Sym[] {
    return this.byFqn.get(fqn) ?? [];
  }

  findShort(name: string): readonly Sym[] {
    return this.byShort.get(name) ?? [];
  }

  /** All exported top-level symbols matching a short name (for auto-import). */
  exportedByName(name: string): Sym[] {
    return (this.byShort.get(name) ?? []).filter((s) => s.exported && !s.container);
  }

  /** All top-level symbols across the index (for workspace symbol search). */
  allTopLevel(): Sym[] {
    const out: Sym[] = [];
    for (const file of this.files.values()) {
      for (const sym of file.symbols) out.push(sym);
    }
    return out;
  }

  /** Resolves a class/interface/type by FQN or short name. */
  findType(name: string): Sym | undefined {
    const clean = name.replace(/<.*$/, '').replace(/\[\]$/, '').trim();
    const byFqn = this.byFqn.get(clean);
    if (byFqn?.length) return byFqn[0];
    const byShort = this.byShort.get(clean);
    if (!byShort?.length) return undefined;
    return byShort.find((s) => s.kind === 'class' || s.kind === 'interface' || s.kind === 'typeAlias' || s.kind === 'enum') ?? byShort[0];
  }

  /** Returns all members of a class/interface/type including inherited ones (iterative, cycle-safe). */
  membersOf(sym: Sym): readonly Sym[] {
    const cached = this.memberCache.get(sym.fqn);
    if (cached) return cached;

    const seenTypes = new Set<string>();
    const seenMembers = new Set<string>();
    const result: Sym[] = [];
    const queue: Sym[] = [sym];

    while (queue.length > 0) {
      const cur = queue.shift()!;
      if (seenTypes.has(cur.fqn)) continue;
      seenTypes.add(cur.fqn);

      for (const m of cur.members ?? []) {
        if (!seenMembers.has(m.name)) {
          seenMembers.add(m.name);
          result.push(m);
        }
      }
      for (const baseName of cur.bases ?? []) {
        const base = this.findType(baseName);
        if (base && !seenTypes.has(base.fqn)) {
          queue.push(base);
        }
      }
    }

    this.memberCache.set(sym.fqn, result);
    return result;
  }

  /** Finds a specific member by name on a class/interface/type (including inherited). */
  member(sym: Sym, name: string): Sym | undefined {
    return this.membersOf(sym).find((m) => m.name === name);
  }

  /** Returns direct subtypes (subclasses & implementers) of a class/interface. */
  subtypesOf(sym: Sym): readonly Sym[] {
    if (!this.children) {
      this.children = new Map();
      for (const file of this.files.values()) {
        for (const s of file.symbols) {
          if (!s.bases) continue;
          for (const baseName of s.bases) {
            const base = this.findType(baseName);
            const key = base?.fqn ?? baseName;
            const list = this.children.get(key);
            if (list) list.push(s);
            else this.children.set(key, [s]);
          }
        }
      }
    }
    return this.children.get(sym.fqn) ?? this.children.get(sym.name) ?? [];
  }
}
