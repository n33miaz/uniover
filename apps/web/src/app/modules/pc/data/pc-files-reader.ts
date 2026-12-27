import { Injectable, inject, signal } from '@angular/core';
import { PC_FILES_LIMITS, PcFiles } from './pc-files';
import { PcFilesApi, type PcFilesFolder, type PcFilesItem } from './pc-files-api';
import { folderTroubleOf, type PcFolderTrouble } from './pc-files-trouble';
import { PcFilesWait } from './pc-files-wait';

/** A line of the page: a folder the PC publishes, or an item of the folder on show. */
export interface PcPlaceRow {
  /** Unique in its folder: the name, or the identifier of what the PC publishes. */
  readonly id: string;
  readonly name: string;
  readonly kind: 'root' | 'folder' | 'file';
  readonly size: number;
  readonly modifiedAt: string;
  readonly onPc: boolean;
}

/** A folder that was opened. What it had stays while the person walks below it. */
export class PcFilesLevel {
  readonly rows = signal<readonly PcPlaceRow[] | null>(null);
  readonly cursor = signal<string | null>(null);
  readonly loading = signal(false);
  readonly trouble = signal<PcFolderTrouble | null>(null);
  readonly lost = signal(false);
  /** Something changed in it while it was not on show. */
  stale = false;
  scroll = 0;
  /** The folder opened from it: the focus returns there. */
  opened: string | null = null;
  reading = new AbortController();

  constructor(
    /** `null` is the list of what the PC publishes. */
    readonly folder: PcFilesFolder | null,
    readonly label: string,
  ) {}
}

export type PcFilesReading = 'first' | 'next' | 'again';

/** How many times a list the PC did not answer in time is asked for again before the person decides. */
const LIST_TRIES = 3;

/** Reads the list of a folder into its level, page by page, and waits out what only needs time. */
@Injectable({ providedIn: 'root' })
export class PcFilesReader {
  private readonly api = inject(PcFilesApi);
  private readonly files = inject(PcFiles);
  private readonly wait = inject(PcFilesWait);
  private readonly limits = inject(PC_FILES_LIMITS);

  /** `again` keeps what is on show until everything it had is here: the place in the list stays. */
  async read(
    level: PcFilesLevel,
    how: PcFilesReading,
    kept: (rows: readonly PcPlaceRow[]) => void,
  ): Promise<void> {
    level.reading.abort();
    const { signal: gone } = (level.reading = new AbortController());
    level.loading.set(true);
    level.trouble.set(null);
    level.lost.set(false);
    level.stale = false;
    const had = level.rows() ?? [];
    let rows = how === 'next' ? had : [];
    let cursor = how === 'next' ? level.cursor() : null;
    try {
      do {
        const page = await this.ask(level, gone, () => this.page(level, cursor));
        if (gone.aborted) return;
        const known = new Set(rows.map(({ id }) => id));
        rows = [...rows, ...page.rows.filter(({ id }) => !known.has(id))];
        cursor = page.cursor;
      } while (how === 'again' && cursor !== null && rows.length < had.length);
      level.rows.set(rows);
      level.cursor.set(cursor);
      kept(rows);
    } catch (error) {
      if (gone.aborted) return;
      const trouble = folderTroubleOf(error);
      level.trouble.set(trouble);
      // The folder itself is gone, or closed: what was in it is no longer there to touch.
      if (how === 'again' && trouble.kind === 'refused') level.rows.set(null);
    } finally {
      if (!gone.aborted) level.loading.set(false);
    }
  }

  private async page(
    { folder }: PcFilesLevel,
    cursor: string | null,
  ): Promise<{ readonly rows: readonly PcPlaceRow[]; readonly cursor: string | null }> {
    if (!folder) {
      const roots = await this.files.readRoots();
      return { rows: roots.map(({ id, label }) => rootRow(id, label)), cursor: null };
    }
    const page = await this.files.control(() => this.api.list(folder, 'name', cursor));
    return { rows: page.items.map(itemRow), cursor: page.cursor ?? null };
  }

  /** Asks until there is an answer. What only needs time, or the connection, is not for the person to solve. */
  private async ask<T>(level: PcFilesLevel, gone: AbortSignal, call: () => Promise<T>): Promise<T> {
    let lost = 0;
    let late = 0;
    let polls = 0;
    for (;;) {
      try {
        const answer = await call();
        if (!gone.aborted) {
          level.lost.set(false);
          level.trouble.set(null);
        }
        return answer;
      } catch (error) {
        if (gone.aborted) throw error;
        const trouble = folderTroubleOf(error);
        const { lostRetryMs, changeRetryMs, approvalPollMs, approvalPolls } = this.limits;
        level.lost.set(trouble.kind === 'lost');
        let ms: number;
        if (trouble.kind === 'lost') {
          level.trouble.set(null);
          ms = lostRetryMs[Math.min(lost++, lostRetryMs.length - 1)];
        } else if (trouble.kind === 'pending' && polls++ < approvalPolls) {
          level.trouble.set(trouble);
          ms = approvalPollMs;
        } else if (trouble.kind === 'again' && late < Math.min(LIST_TRIES, changeRetryMs.length)) {
          ms = changeRetryMs[late++];
        } else {
          throw error;
        }
        await this.wait.for(ms, gone, trouble.kind === 'lost');
        if (gone.aborted) throw error;
      }
    }
  }
}

function rootRow(id: string, name: string): PcPlaceRow {
  return { id, name, kind: 'root', size: 0, modifiedAt: '', onPc: true };
}

function itemRow({ name, kind, size, modifiedAt, onPc }: PcFilesItem): PcPlaceRow {
  const folder = kind === 'folder';
  return {
    id: name,
    name,
    kind: folder ? 'folder' : 'file',
    size: Number(size),
    modifiedAt,
    onPc,
  };
}
