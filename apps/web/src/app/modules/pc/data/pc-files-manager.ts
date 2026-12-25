import { DOCUMENT, Location } from '@angular/common';
import { Injectable, computed, effect, inject, signal, untracked } from '@angular/core';
import { NavigationEnd, Router } from '@angular/router';
import { PcChoice } from '../../../core/direct/pc-choice';
import { PC_FILES_LIMITS, PcFiles, nameForPc } from './pc-files';
import {
  FILES_PAGE,
  PcFilesApi,
  sameFolder,
  type PcFilesFolder,
  type PcFilesItem,
} from './pc-files-api';
import { PcFilesChanges, type PcChangeOrder } from './pc-files-changes';
import { folderTroubleOf, nameUnfit, type PcFolderTrouble } from './pc-files-trouble';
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

/** The items on their way to another folder. */
export interface PcItemsClipboard {
  readonly kind: 'copy' | 'move';
  readonly from: PcFilesFolder;
  readonly names: readonly string[];
  /** Which of them are folders. */
  readonly folders: readonly string[];
}

export type PcFilesQuestion =
  | { readonly kind: 'recycle' | 'bring'; readonly rows: readonly PcPlaceRow[] }
  | { readonly kind: 'send'; readonly files: readonly File[] }
  | { readonly kind: 'move-folder'; readonly names: readonly string[]; readonly to: string }
  | {
      readonly kind: 'conflict';
      readonly names: readonly string[];
      /** Only a file may take the place of a file. */
      readonly replace: boolean;
    };

export type PcFilesAnswer = 'yes' | 'replace' | 'both';

/** Where the focus goes once the list is drawn; `always`, also when something else has it. */
export interface PcFilesFocus {
  readonly id: string | null;
  readonly index: number;
  readonly always: boolean;
}

/** The mark of a step of this page in the history: a number, never the name of a folder. */
const STEP = 'pcFiles';
interface Step {
  readonly visit: string;
  readonly depth: number;
}

/** A folder that was opened. What it had stays while the person walks below it. */
class Level {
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

type Reading = 'first' | 'next' | 'again';

/** How many times a list the PC did not answer in time is asked for again before the person decides. */
const LIST_TRIES = 3;

/**
 * What the page of the files shows and does: the walk through the folders, the selection, the items on their way to another
 * folder and the questions. Each folder opened is a step of the browser history, so the back gesture goes up one folder
 * before it leaves; the step holds only its depth. It lives while the address is the one of the page: the shell takes the
 * page out when the PC goes away, and puts it back where it was.
 *
 * No name leaves the memory of this page: not to the address, the storage, a log or the telemetry.
 */
@Injectable({ providedIn: 'root' })
export class PcFilesManager {
  private readonly api = inject(PcFilesApi);
  private readonly files = inject(PcFiles);
  private readonly changes = inject(PcFilesChanges);
  private readonly wait = inject(PcFilesWait);
  private readonly limits = inject(PC_FILES_LIMITS);
  private readonly location = inject(Location);
  private readonly win = inject(DOCUMENT).defaultView;

  private readonly levels = signal<readonly Level[]>([]);
  private readonly depth = signal(0);
  private readonly level = computed<Level | undefined>(() => this.levels()[this.depth()]);
  private readonly picked = signal<ReadonlySet<string> | null>(null);
  private readonly held = signal<PcItemsClipboard | null>(null);
  private readonly asked = signal<PcFilesQuestion | null>(null);
  private readonly wantedFocus = signal<PcFilesFocus | null>(null);
  /** What a yes, or a no, to the open question does. */
  private onAnswer: ((answer: PcFilesAnswer | null) => void) | null = null;
  private visit: string | null = null;

  readonly trail = computed(() =>
    this.levels()
      .slice(0, this.depth() + 1)
      .map(({ label }) => label),
  );
  readonly folder = computed(() => this.level()?.folder ?? null);
  /** `null` until the first answer. */
  readonly rows = computed(() => this.level()?.rows() ?? null);
  readonly more = computed(() => (this.level()?.cursor() ?? null) !== null);
  readonly loading = computed(() => this.level()?.loading() ?? false);
  readonly trouble = computed(() => this.level()?.trouble() ?? null);
  readonly lost = computed(() => this.level()?.lost() ?? false);

  /** The identifiers of the selected rows; `null` while nothing is being selected. */
  readonly selection = this.picked.asReadonly();
  readonly selected = computed(() => {
    const picked = this.picked();
    return picked ? (this.rows() ?? []).filter(({ id }) => picked.has(id)) : [];
  });
  readonly clipboard = this.held.asReadonly();
  /** Why the items cannot be pasted in the folder on show, or `null`. */
  readonly pasteBlock = computed(() => {
    const held = this.held();
    const to = this.folder();
    if (!held) return null;
    if (!to) return $localize`:@@pc.files.paste.roots:Abra uma pasta para colar.`;
    if (held.kind === 'move' && sameFolder(held.from, to)) {
      return $localize`:@@pc.files.paste.same:Os itens já estão nesta pasta.`;
    }
    return held.folders.some((name) => holds(childOf(held.from, name), to))
      ? $localize`:@@pc.files.paste.inside:Uma pasta não cabe dentro dela mesma.`
      : null;
  });
  readonly question = this.asked.asReadonly();
  readonly focus = this.wantedFocus.asReadonly();
  readonly working = this.changes.working;
  readonly busy = computed(() => this.working() !== null);
  /** Why the last thing the person asked for did not happen. */
  readonly problem = signal<string | null>(null);

  constructor() {
    this.location.subscribe(({ state }) => this.moved(state));
    inject(Router).events.subscribe((event) => {
      if (event instanceof NavigationEnd && !this.location.path().startsWith(FILES_PAGE))
        this.reset();
    });
    const choice = inject(PcChoice);
    let scope = choice.scope();
    effect(() => {
      const now = choice.scope();
      if (now === scope) return;
      scope = now;
      untracked(() => {
        if (this.visit === null) return;
        this.reset();
        this.enter();
      });
    });
    let landed = this.files.landed();
    effect(() => {
      const now = this.files.landed();
      if (now === landed) return;
      landed = now;
      untracked(() => this.touched(now));
    });
  }

  // ---- the walk ----------------------------------------------------------------------------------

  /** The page is on the screen. */
  enter(): void {
    if (this.visit !== null) {
      const level = this.level();
      if (level) void this.read(level, 'again');
      return;
    }
    this.visit = crypto.randomUUID();
    const roots = new Level(null, $localize`:@@pc.files.trail.pc:PC`);
    this.levels.set([roots]);
    this.depth.set(0);
    const state = this.location.getState() as Record<string, unknown> | null;
    this.location.replaceState(this.location.path(), '', { ...state, ...this.step(0) });
    void this.read(roots, 'first');
  }

  /** The person left the page: it starts over the next time. A change the PC is making goes on. */
  reset(): void {
    for (const level of this.levels()) level.reading.abort();
    this.visit = null;
    this.levels.set([]);
    this.depth.set(0);
    this.picked.set(null);
    this.held.set(null);
    this.asked.set(null);
    this.onAnswer = null;
    this.wantedFocus.set(null);
    this.problem.set(null);
  }

  open(row: PcPlaceRow): void {
    const from = this.level();
    if (!from || row.kind === 'file' || !row.onPc) return;
    from.scroll = this.win?.scrollY ?? 0;
    from.opened = row.id;
    const folder = from.folder ? childOf(from.folder, row.name) : { root: row.id, path: [] };
    const next = new Level(folder, row.name);
    const depth = this.depth() + 1;
    for (const gone of this.levels().slice(depth)) gone.reading.abort();
    this.levels.update((levels) => [...levels.slice(0, depth), next]);
    this.location.go(this.location.path(), '', this.step(depth));
    this.show(depth);
    void this.read(next, 'first');
  }

  /** Back to a level of the trail, through the history: the gesture and the trail are the same walk. */
  goTo(depth: number): void {
    const steps = depth - this.depth();
    if (steps !== 0) this.location.historyGo(steps);
  }

  private step(depth: number): Record<string, Step> {
    return { [STEP]: { visit: this.visit!, depth } };
  }

  /** A step of the history. The ones without the mark are of the router. */
  private moved(state: unknown): void {
    const step = (state as Record<string, Step | undefined> | null)?.[STEP];
    if (!step || this.visit === null) return;
    if (step.visit !== this.visit) {
      // A step of a visit that ended: there is nothing to go back to in it.
      this.location.back();
      return;
    }
    const from = this.level();
    if (!this.levels()[step.depth] || step.depth === this.depth()) return;
    if (from) from.scroll = this.win?.scrollY ?? 0;
    this.show(step.depth);
    const level = this.level()!;
    if (level.stale) void this.read(level, 'again');
  }

  private show(depth: number): void {
    const up = depth < this.depth();
    this.depth.set(depth);
    this.picked.set(null);
    this.problem.set(null);
    this.dismiss();
    this.wantedFocus.set({ id: up ? this.level()!.opened : null, index: -1, always: true });
  }

  /** Where the list was when the person left this folder. */
  get scroll(): number {
    return this.level()?.scroll ?? 0;
  }

  // ---- the lists ---------------------------------------------------------------------------------

  loadMore(): void {
    const level = this.level();
    if (level && level.cursor() !== null && !level.loading()) void this.read(level, 'next');
  }

  /** The person asks again, after doing what the line said. */
  retry(): void {
    const level = this.level();
    if (!level) return;
    void this.read(level, level.rows() === null ? 'first' : 'again');
  }

  /** `again` keeps what is on show until everything it had is here: the place in the list stays. */
  private async read(level: Level, how: Reading): Promise<void> {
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
      this.keepSelected(level, rows);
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
    { folder }: Level,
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
  private async ask<T>(level: Level, gone: AbortSignal, call: () => Promise<T>): Promise<T> {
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

  /** Reads again the folders where something changed: the one on show now, the others when they are back on show. */
  private touched(folders: readonly PcFilesFolder[]): void {
    const shown = this.level();
    for (const level of this.levels()) {
      const { folder } = level;
      if (!folder || !folders.some((other) => sameFolder(other, folder))) continue;
      if (level === shown) void this.read(level, 'again');
      else level.stale = true;
    }
  }

  // ---- the selection -----------------------------------------------------------------------------

  /** Starts to select, with this row when the person pressed one. */
  select(row?: PcPlaceRow): void {
    if (!this.folder()) return;
    this.problem.set(null);
    this.picked.set(new Set(row ? [row.id] : []));
  }

  toggle(row: PcPlaceRow): void {
    this.picked.update((picked) => {
      const next = new Set(picked);
      if (!next.delete(row.id)) next.add(row.id);
      return next;
    });
  }

  endSelection(): void {
    this.picked.set(null);
  }

  /** An item that left the folder leaves the selection. */
  private keepSelected(level: Level, rows: readonly PcPlaceRow[]): void {
    const picked = this.picked();
    if (!picked || level !== this.level()) return;
    this.picked.set(new Set(rows.map(({ id }) => id).filter((id) => picked.has(id))));
  }

  // ---- what the person asks for ------------------------------------------------------------------

  take(kind: 'copy' | 'move', rows = this.selected()): void {
    const from = this.folder();
    if (!from || rows.length === 0) return;
    const folders = rows.filter((row) => row.kind === 'folder');
    this.held.set({ kind, from, names: namesOf(rows), folders: namesOf(folders) });
    this.picked.set(null);
    this.problem.set(null);
  }

  /** Gives up pasting: the items stay where they are. */
  drop(): void {
    this.held.set(null);
  }

  async paste(): Promise<void> {
    const held = this.held();
    const to = this.folder();
    if (!held || !to || this.pasteBlock() !== null || this.busy()) return;
    if (held.kind !== 'move' || held.folders.length === 0) return this.carry(held, to, 'refuse');
    const { names } = held;
    this.put({ kind: 'move-folder', names, to: this.trail().at(-1)! }, (answer) => {
      if (answer) void this.carry(held, to, 'refuse');
    });
  }

  recycle(rows: readonly PcPlaceRow[]): void {
    const folder = this.folder();
    if (!folder || rows.length === 0 || this.busy()) return;
    this.put({ kind: 'recycle', rows }, (answer) => {
      if (!answer) return;
      this.picked.set(null);
      const index = this.placeOf(rows);
      void this.change({ kind: 'recycle', folder, names: namesOf(rows) }, { index }).then(
        (trouble) => this.problem.set(trouble),
      );
    });
  }

  /** Why the folder was not made, for the one who typed its name; `null` when it was, or the person gave up. */
  createFolder(name: string): Promise<string | null> {
    return this.nameIt(name, (newName, folder) => ({ kind: 'folder', folder, newName }));
  }

  rename(row: PcPlaceRow, name: string): Promise<string | null> {
    if (name.trim() === row.name) return Promise.resolve(null);
    return this.nameIt(name, (newName, folder) => ({
      kind: 'rename',
      folder,
      names: [row.name],
      newName,
    }));
  }

  /** One after the other, in the order of the list. */
  bring(rows: readonly PcPlaceRow[]): void {
    const folder = this.folder();
    if (!folder || rows.length === 0) return;
    this.askIfMany(rows, { kind: 'bring', rows }, () => {
      this.picked.set(null);
      this.files.bringAll(rows, folder);
    });
  }

  send(files: readonly File[]): void {
    const folder = this.folder();
    if (!folder || files.length === 0) return;
    this.askIfMany(files, { kind: 'send', files }, () => this.files.send(files, folder));
  }

  cancelChange(): void {
    this.changes.cancel();
  }

  // ---- the questions -----------------------------------------------------------------------------

  accept(answer: PcFilesAnswer = 'yes'): void {
    this.answer(answer);
  }

  /** The no to the open question, if there is one. */
  dismiss(): void {
    this.answer(null);
  }

  private put(question: PcFilesQuestion, then: (answer: PcFilesAnswer | null) => void): void {
    this.problem.set(null);
    this.onAnswer = then;
    this.asked.set(question);
  }

  private answer(answer: PcFilesAnswer | null): void {
    const then = this.onAnswer;
    this.onAnswer = null;
    this.asked.set(null);
    then?.(answer);
  }

  private askIfMany(
    files: readonly { readonly size: number }[],
    question: PcFilesQuestion,
    go: () => void,
  ): void {
    if (!this.files.needsConfirmation(files)) return go();
    this.put(question, (answer) => {
      if (answer) go();
    });
  }

  // ---- the changes -------------------------------------------------------------------------------

  private async nameIt(
    typed: string,
    order: (newName: string, folder: PcFilesFolder) => PcChangeOrder,
  ): Promise<string | null> {
    const folder = this.folder();
    if (!folder || this.busy()) return null;
    const name = typed.trim().normalize('NFC');
    if (nameForPc(name) !== name) return nameUnfit();
    return this.change(order(name, folder), { id: name }, name);
  }

  /** Copies or moves to `to`; a name that is already there comes back as a question. */
  private async carry(
    held: PcItemsClipboard,
    to: PcFilesFolder,
    conflict: 'refuse' | 'replace' | 'rename',
  ): Promise<void> {
    const { visit } = this;
    const there = this.rows() ?? [];
    this.held.set(null);
    const { kind, from, names } = held;
    const end = await this.changes.run({ kind, folder: from, names, to, conflict });
    if (end.kind === 'gone') return;
    this.settle([from, to], {});
    if (end.kind !== 'refused' || visit !== this.visit) return;
    const { trouble, left } = end;
    const rest = { ...held, names: left, folders: held.folders.filter((f) => left.includes(f)) };
    if (trouble.reason !== 'exists') {
      this.problem.set(trouble.text);
      // Where the PC may still be working the items may be on their way: they are not offered again.
      if (trouble.kind === 'refused') this.held.set(rest);
      return;
    }
    const replace = !sameFolder(from, to) && rest.folders.length === 0 && !folderNamed(there, left);
    this.put({ kind: 'conflict', names: left, replace }, (answer) => {
      if (answer) void this.carry(rest, to, answer === 'replace' ? 'replace' : 'rename');
      else if (visit === this.visit) this.held.set(rest);
    });
  }

  /** `null` when it was done or cancelled; else why not, in one line. */
  private async change(
    order: PcChangeOrder,
    focus: { readonly id?: string; readonly index?: number },
    name?: string,
  ): Promise<string | null> {
    this.problem.set(null);
    const end = await this.changes.run(order);
    if (end.kind === 'gone') return null;
    this.settle([order.folder], end.kind === 'done' ? focus : {});
    if (end.kind !== 'refused') return null;
    return end.trouble.reason === 'exists' && name !== undefined
      ? $localize`:@@pc.files.conflict.one:Já existe ${name}:name: aqui.`
      : end.trouble.text;
  }

  /** After every end, not only a good one: what was done before a refusal, or a cancel, stays done. */
  private settle(
    folders: readonly PcFilesFolder[],
    { id = null, index = -1 }: { readonly id?: string | null; readonly index?: number },
  ): void {
    this.touched(folders);
    this.wantedFocus.set({ id, index, always: false });
  }

  private placeOf(rows: readonly PcPlaceRow[]): number {
    return (this.rows() ?? []).findIndex(({ id }) => id === rows[0].id);
  }
}

const namesOf = (rows: readonly PcPlaceRow[]) => rows.map(({ name }) => name);

function childOf({ root, path }: PcFilesFolder, name: string): PcFilesFolder {
  return { root, path: [...path, name] };
}

/** `inner` is `outer` or is inside it. */
function holds(outer: PcFilesFolder, inner: PcFilesFolder): boolean {
  return outer.root === inner.root && outer.path.every((name, at) => name === inner.path[at]);
}

/** Windows does not tell the case of two names apart. */
function folderNamed(rows: readonly PcPlaceRow[], names: readonly string[]): boolean {
  const wanted = new Set(names.map((name) => name.toLowerCase()));
  return rows.some(({ kind, name }) => kind === 'folder' && wanted.has(name.toLowerCase()));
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
