import { signal } from '@angular/core';

export interface Page<T> {
  readonly items: readonly T[];
  /** Where the next page starts; `null`: this one is the last. */
  readonly nextCursor: string | null;
}

/** A list that grows one page at a time. A page that fails keeps what is there, and the next try starts from the same place. */
export class PagedList<T> {
  private readonly rows = signal<readonly T[]>([]);
  private readonly next = signal<string | null>(null);
  private readonly waiting = signal(false);
  private readonly error = signal<unknown>(null);
  /** Each reading has a number: an answer that is no longer waited for changes nothing. */
  private turn = 0;

  readonly items = this.rows.asReadonly();
  readonly cursor = this.next.asReadonly();
  readonly loading = this.waiting.asReadonly();
  /** Why the last page did not come; `null` when it did. */
  readonly failed = this.error.asReadonly();

  constructor(private readonly read: (cursor: string | null) => Promise<Page<T>>) {}

  /** The next page; while one is on its way, nothing. */
  async more(): Promise<void> {
    if (!this.waiting()) await this.again();
  }

  /** The same page once more, without waiting for an answer that is late. */
  async again(): Promise<void> {
    const turn = ++this.turn;
    this.waiting.set(true);
    this.error.set(null);
    try {
      const page = await this.read(this.next());
      if (turn !== this.turn) return;
      this.rows.update((rows) => [...rows, ...page.items]);
      this.next.set(page.nextCursor);
    } catch (error) {
      if (turn === this.turn) this.error.set(error ?? new Error('unknown'));
    } finally {
      if (turn === this.turn) this.waiting.set(false);
    }
  }

  /** From the first page, with nothing of before. */
  restart(): Promise<void> {
    this.rows.set([]);
    this.next.set(null);
    return this.again();
  }
}
