import { Injectable, effect, inject, signal, untracked } from '@angular/core';
import { PcChoice } from '../../../core/direct/pc-choice';
import { PcAvailability } from '../../../core/modules/pc-availability';
import { registerUnsavedWork } from '../../../core/pwa/unsaved-work';
import { SessionState } from '../../../core/session/session-state';
import { PC_FILES_LIMITS } from './pc-files';
import { PcFilesApi, type PcFilesChange, type PcFilesFolder } from './pc-files-api';
import { folderTroubleOf, type PcFolderTrouble } from './pc-files-trouble';
import { PcFilesWait } from './pc-files-wait';

export type PcChangeKind = 'folder' | 'rename' | 'move' | 'copy' | 'recycle';

/** What the person asked for, whatever its size. */
export interface PcChangeOrder {
  readonly kind: PcChangeKind;
  readonly folder: PcFilesFolder;
  readonly names?: readonly string[];
  readonly newName?: string;
  readonly to?: PcFilesFolder;
  readonly conflict?: 'rename' | 'replace' | 'refuse';
}

export interface PcChangeWorking {
  readonly kind: PcChangeKind;
  readonly count: number;
  /** What it waits for before it asks again: the PC to end, the connection, or the owner. */
  readonly waiting: 'pc' | 'connection' | 'owner' | null;
  readonly cancelling: boolean;
  /** The request to cancel did not get to the PC. */
  readonly cancelFailed: boolean;
}

export type PcChangeEnd =
  | { readonly kind: 'done' | 'cancelled' }
  /** The PC or the account it was for is no longer in use. */
  | { readonly kind: 'gone' }
  | {
      readonly kind: 'refused';
      readonly trouble: PcFolderTrouble;
      /** The names of the part that was refused and of the ones after it. */
      readonly left: readonly string[];
    };

interface Job {
  readonly order: PcChangeOrder;
  readonly pc: string | null;
  readonly gone: AbortController;
  /** Of the part the PC has now. */
  id: string;
  /** The person asked for it to stop: no other part goes. */
  stopped: boolean;
  /** The request to cancel on its way; `true` when the PC got it. */
  cancel: Promise<boolean> | null;
  /** The wait before asking again. */
  nap: AbortController;
}

/** What the API writes as `\uXXXX` in the message for the PC, besides everything out of ASCII. */
const ESCAPED = /[^\x20-\x7e]|["&'+<>`]/g;

/** How long the API makes this value in the message for the PC, which is what its limit counts. */
export function rawLength(value: unknown): number {
  if (typeof value === 'string') return 2 + value.length + 5 * (value.match(ESCAPED)?.length ?? 0);
  if (Array.isArray(value)) {
    return 2 + value.reduce<number>((total, item) => total + rawLength(item) + 1, 0);
  }
  if (value !== null && typeof value === 'object') {
    return Object.entries(value).reduce(
      (total, [key, item]) => total + rawLength(key) + rawLength(item) + 2,
      2,
    );
  }
  return String(value).length;
}

/**
 * The changes in the folders of the PC, one at a time. The phone names each part of a change (`changeId`), so asking again
 * about one the PC did not end in time never makes it run twice. It lives as long as the app: leaving the page does not
 * stop what the PC is doing.
 */
@Injectable({ providedIn: 'root' })
export class PcFilesChanges {
  private readonly api = inject(PcFilesApi);
  private readonly limits = inject(PC_FILES_LIMITS);
  private readonly availability = inject(PcAvailability);
  private readonly wait = inject(PcFilesWait);
  private readonly now = signal<PcChangeWorking | null>(null);
  private job: Job | null = null;

  readonly working = this.now.asReadonly();

  constructor() {
    registerUnsavedWork(() => this.now() !== null, 'live');
    // Runs while the previous PC still gets the requests.
    inject(PcChoice).onLeave(() => this.leave());
    const session = inject(SessionState);
    let account = session.accountId();
    effect(() => {
      const next = session.accountId();
      if (next === account) return;
      account = next;
      // The request to cancel would go with the login of another person.
      untracked(() => this.leave(false));
    });
  }

  /** Resolves when nothing more is on its way. Only one at a time: the screen offers no other meanwhile. */
  async run(order: PcChangeOrder): Promise<PcChangeEnd> {
    if (this.job) throw new Error('a change is already on its way');
    const job: Job = {
      order,
      pc: this.availability.inUse(),
      gone: new AbortController(),
      id: '',
      stopped: false,
      cancel: null,
      nap: new AbortController(),
    };
    this.job = job;
    this.now.set({
      kind: order.kind,
      count: order.names?.length ?? 1,
      waiting: null,
      cancelling: false,
      cancelFailed: false,
    });
    try {
      const parts = this.partsOf(order);
      for (const [index, names] of parts.entries()) {
        const end = await this.part(job, names);
        if (job.gone.signal.aborted) return { kind: 'gone' };
        if (end === 'cancelled') return { kind: 'cancelled' };
        if (end) return { kind: 'refused', trouble: end, left: parts.slice(index).flat() };
        if (job.stopped && index < parts.length - 1) return { kind: 'cancelled' };
      }
      return { kind: 'done' };
    } finally {
      if (this.job === job) {
        this.job = null;
        this.now.set(null);
      }
    }
  }

  /** What was done stays done. */
  cancel(): void {
    const job = this.job;
    if (!job || job.cancel) return;
    job.stopped = true;
    this.show(job, { cancelling: true, cancelFailed: false });
    job.cancel = this.api.cancel(job.id, job.pc).then(
      () => true,
      () => {
        // The person can ask again.
        job.cancel = null;
        this.show(job, { cancelling: false, cancelFailed: true });
        return false;
      },
    );
    job.nap.abort();
  }

  private leave(tellPc = true): void {
    const job = this.job;
    if (!job) return;
    this.job = null;
    this.now.set(null);
    if (tellPc && !job.cancel) void this.api.cancel(job.id, job.pc).catch(() => undefined);
    job.gone.abort();
    job.nap.abort();
  }

  /** One request, asked until the PC says how it ended. `null`: it is done. */
  private async part(
    job: Job,
    names: readonly string[],
  ): Promise<PcFolderTrouble | 'cancelled' | null> {
    const { gone } = job;
    job.id = crypto.randomUUID();
    const change = requestOf(job.order, job.id, names);
    let retries = 0;
    let polls = 0;
    for (;;) {
      try {
        await this.api.change(change);
        return null;
      } catch (error) {
        if (gone.signal.aborted) return 'cancelled';
        // After its own cancel whatever the PC answers is the end of it (`changed`, as a rule).
        if (job.cancel && (await job.cancel)) return 'cancelled';
        const trouble = folderTroubleOf(error);
        const owner = trouble.kind === 'pending';
        const lost = trouble.kind === 'lost';
        if (!owner && !lost && trouble.kind !== 'again') return trouble;
        const wait = owner
          ? polls++ < this.limits.approvalPolls
            ? this.limits.approvalPollMs
            : undefined
          : this.limits.changeRetryMs[retries++];
        if (wait === undefined) return lost || owner ? trouble : { ...trouble, text: notEnded() };
        this.show(job, { waiting: owner ? 'owner' : lost ? 'connection' : 'pc' });
        job.nap = new AbortController();
        await this.wait.for(wait, job.nap.signal, lost);
        if (gone.signal.aborted) return 'cancelled';
        if (job.cancel && (await job.cancel)) return 'cancelled';
        this.show(job, { waiting: null });
      }
    }
  }

  private show(job: Job, change: Partial<PcChangeWorking>): void {
    if (this.job === job) this.now.update((now) => now && { ...now, ...change });
  }

  /** The names of each request: as many as one takes, never less than one. */
  private partsOf(order: PcChangeOrder): readonly (readonly string[])[] {
    const names = order.names ?? [];
    if (names.length === 0) return [[]];
    const base = rawLength(requestOf(order, crypto.randomUUID(), []));
    const parts: string[][] = [];
    let room = 0;
    for (const name of names) {
      const size = rawLength(name) + 1;
      const last = parts.at(-1);
      if (last && last.length < this.limits.changeNames && size <= room) {
        last.push(name);
        room -= size;
      } else {
        parts.push([name]);
        room = this.limits.changeBytes - base - size;
      }
    }
    return parts;
  }
}

/** The contract is closed: a field only goes in the kinds that have it. */
function requestOf(
  order: PcChangeOrder,
  changeId: string,
  names: readonly string[],
): PcFilesChange {
  const { kind, folder, newName, to, conflict } = order;
  const request: PcFilesChange = { changeId, kind, folder: plain(folder) };
  if (order.names) request.names = [...names];
  if (newName !== undefined) request.newName = newName;
  if (to) request.to = plain(to);
  if (conflict) request.conflict = conflict;
  return request;
}

const plain = ({ root, path }: PcFilesFolder) => ({ root, path: [...path] });

const notEnded = () =>
  $localize`:@@pc.files.change.late:O PC ainda não terminou. Confira a pasta daqui a pouco.`;
