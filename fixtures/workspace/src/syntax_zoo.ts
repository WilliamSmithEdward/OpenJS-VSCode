// Syntax zoo exercising modern ES2025, TypeScript, and generics.
export type Nullable<T> = T | null | undefined;
export enum Role {
  Admin = 'admin',
  Member = 'member',
}

export abstract class BaseEntity<TId = string> {
  abstract readonly id: TId;
  #secret = 42;
  static count = 0;
  static {
    BaseEntity.count++;
  }
  get secret(): number {
    return this.#secret;
  }
}

export class Account extends BaseEntity<number> {
  constructor(public readonly id: number, public label: string) {
    super();
  }
  async fetchMeta(): Promise<Record<string, unknown>> {
    const items = [1, 2, 3].map((n) => n * 2);
    const re = /^acc_\d+$/i;
    const ok = re.test(`acc_${this.id}`);
    return { id: this.id, ok, items } satisfies Record<string, unknown>;
  }
}
