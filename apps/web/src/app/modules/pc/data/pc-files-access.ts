import { Injectable, computed, effect, inject, signal, untracked } from '@angular/core';
import { PcAvailability } from '../../../core/modules/pc-availability';
import { PcFiles } from './pc-files';
import { PcFilesApi, type PcFilesAccessAnswer } from './pc-files-api';
import { PcStore } from './pc-store';
import { PC_FILES_CAPABILITY } from './pc-types';

/** Declared by a PC that tells whether its files are on, and turns them off when asked. */
export const PC_FILES_ACCESS_CAPABILITY = 'pc.files.access.v1';

export interface PcFilesAccessState {
  readonly on: boolean;
  /** Since when they are on for every phone of the account; `null` while the PC asks about each one. */
  readonly since: string | null;
}

/**
 * Whether the files of the PC in use are on. They are only turned off from here: turning them on is done at the PC. A
 * reading that fails shows nothing, because it is not what the page is for.
 */
@Injectable({ providedIn: 'root' })
export class PcFilesAccess {
  private readonly api = inject(PcFilesApi);
  private readonly store = inject(PcStore);
  private readonly files = inject(PcFiles);
  private readonly pc = inject(PcAvailability);
  private readonly read = signal<(PcFilesAccessState & { readonly of: string }) | null>(null);
  private turn = 0;

  /** What is being shown belongs to one PC, and changes when that PC starts or stops offering its files. */
  private readonly subject = computed(() => {
    const capabilities = this.store.capabilities();
    if (!this.files.allowed() || !capabilities.includes(PC_FILES_ACCESS_CAPABILITY)) return null;
    return `${this.pc.inUse()} ${capabilities.includes(PC_FILES_CAPABILITY)}`;
  });

  /** `null` for a PC without support, without permission, or before the answer. */
  readonly state = computed<PcFilesAccessState | null>(() => {
    const read = this.read();
    return read !== null && read.of === this.subject() ? read : null;
  });

  constructor() {
    effect(() => {
      if (this.subject() !== null) untracked(() => void this.load());
    });
  }

  async load(): Promise<void> {
    try {
      await this.ask(() => this.api.access());
    } catch {
      // Told by nobody: the files themselves say what is wrong with the PC.
    }
  }

  /** Turns them off on the PC; throws when it could not. */
  turnOff(): Promise<void> {
    return this.ask(() => this.api.accessOff());
  }

  private async ask(call: () => Promise<PcFilesAccessAnswer>): Promise<void> {
    const of = this.subject();
    if (of === null) return;
    const turn = ++this.turn;
    const answer = await call();
    // A slower answer of before does not undo what came after it.
    if (turn !== this.turn) return;
    this.read.set({ of, on: answer.state === 'on', since: answer.since ?? null });
  }
}
