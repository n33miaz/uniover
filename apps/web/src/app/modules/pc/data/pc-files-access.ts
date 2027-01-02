import { DestroyRef, Injectable, computed, effect, inject, signal, untracked } from '@angular/core';
import { ConnectivityService } from '../../../core/connectivity/connectivity.service';
import { ResumeGrace } from '../../../core/connectivity/resume-grace';
import { PcAvailability } from '../../../core/modules/pc-availability';
import { PcFiles } from './pc-files';
import { PcFilesApi, type PcFilesAccessAnswer } from './pc-files-api';
import { PcFilesError } from './pc-files-trouble';
import { PcStore } from './pc-store';
import { PC_FILES_CAPABILITY } from './pc-types';

/** Declared by a PC that tells whether its files are on, and turns them off when asked. */
export const PC_FILES_ACCESS_CAPABILITY = 'pc.files.access.v1';

export interface PcFilesAccessState {
  readonly on: boolean;
  /** Since when they are on for every phone of the account; `null` while the PC asks about each one. */
  readonly since: string | null;
}

/** A PC, and whether it offers its files. It is another one each time any of the two changes. */
interface Subject {
  readonly pc: string | null;
  readonly offers: boolean;
}

/** What is said when the files were not turned off because nothing was asked of the PC. */
export const filesNotTurnedOff = (): string =>
  $localize`:@@pc.files.access.not-done:Os arquivos não foram desligados. Confira o PC em uso e tente de novo.`;

/**
 * Whether the files of the PC in use are on. They are only turned off from here: turning them on is done at the PC. A
 * reading that fails shows nothing new, because it is not what the page is for; it is done again at the next reason.
 */
@Injectable({ providedIn: 'root' })
export class PcFilesAccess {
  private readonly api = inject(PcFilesApi);
  private readonly store = inject(PcStore);
  private readonly files = inject(PcFiles);
  private readonly availability = inject(PcAvailability);
  private readonly connectivity = inject(ConnectivityService);
  private readonly grace = inject(ResumeGrace);
  private readonly read = signal<(PcFilesAccessState & { readonly of: Subject }) | null>(null);
  /** The PC whose files were turned off from here, until it says that they are on. */
  private readonly offAt = signal<{ readonly pc: string | null } | null>(null);
  /** How many pages are open, and how many times the app came back to one. */
  private readonly visits = signal(0);
  private readonly returns = signal(0);
  /** The questions are numbered as they leave; `applied` is the one that the state came from. */
  private started = 0;
  private applied = 0;

  /** The PC in use: the one that a question on the screen is about. */
  readonly pc = this.availability.inUse;

  /** What is being shown belongs to one PC, and is dropped when that PC starts or stops offering its files. */
  private readonly subject = computed<Subject | null>(
    () => {
      const capabilities = this.store.capabilities();
      if (!this.files.allowed() || !capabilities.includes(PC_FILES_ACCESS_CAPABILITY)) return null;
      return { pc: this.pc(), offers: capabilities.includes(PC_FILES_CAPABILITY) };
    },
    { equal: (one, other) => one?.pc === other?.pc && one?.offers === other?.offers },
  );

  /** `null` for a PC without support, without permission, or before the answer. */
  readonly state = computed<PcFilesAccessState | null>(() => {
    const read = this.read();
    return read !== null && read.of === this.subject() ? read : null;
  });

  /** They were turned off from here, even while the PC is read again because it stopped offering them. */
  readonly turnedOffHere = computed(() => {
    const off = this.offAt();
    return off !== null && off.pc === this.pc();
  });

  constructor() {
    effect(() => {
      this.returns();
      const subject = this.subject();
      const reachable = this.store.canSend() && this.connectivity.serverState() === 'ok';
      if (this.visits() > 0 && reachable && subject !== null) untracked(() => void this.load());
    });
  }

  /** The page that shows it is open: it is read now, and again when the app, the network or the PC comes back. */
  visit(page: DestroyRef): void {
    this.visits.update((count) => count + 1);
    const stop = this.grace.subscribe((event) => {
      if (event === 'begin') this.returns.update((count) => count + 1);
    });
    page.onDestroy(() => {
      stop();
      this.visits.update((count) => count - 1);
    });
  }

  private async load(): Promise<void> {
    const of = this.subject();
    const turn = ++this.started;
    try {
      const answer = await this.api.access();
      // A slower answer of before does not undo what came after it.
      if (of !== null && of === this.subject() && turn > this.applied)
        this.accept(of, turn, answer);
    } catch {
      // Told by nobody: the files themselves say what is wrong with the PC.
    }
  }

  /** Turns them off on `pc`, the one the person was asked about; throws when it could not, or when nothing was sent. */
  async turnOff(pc: string | null): Promise<void> {
    if (this.subject() === null || this.pc() !== pc)
      throw new PcFilesError({ kind: 'person', text: filesNotTurnedOff() });
    const answer = await this.api.accessOff(pc);
    this.offAt.set({ pc });
    const now = this.subject();
    // Every reading still on its way was asked before this answer.
    if (now?.pc === pc) this.accept(now, ++this.started, answer);
  }

  private accept(of: Subject, turn: number, answer: PcFilesAccessAnswer): void {
    this.applied = turn;
    const on = answer.state === 'on';
    if (on) this.offAt.set(null);
    this.read.set({ of, on, since: answer.since ?? null });
  }
}
