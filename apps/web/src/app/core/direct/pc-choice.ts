import { Injectable, computed, inject, linkedSignal, signal } from '@angular/core';
import { SessionState } from '../session/session-state';

/** Per account on this device: the PC the person picked. */
export const PC_CHOICE_KEY = 'uniover.pc.choice.v1';

/** How long the PC being left may hold the change: one that is off never answers. */
export const PC_LEAVE_TIMEOUT_MS = 1_500;

export interface ChosenPc {
  readonly id: string;
  readonly name: string;
}

/** Runs while the previous PC is still the chosen one; the promise ends when it was told to let go. */
export type PcLeaveListener = () => void | Promise<unknown>;

export function pcChoiceStorageKey(accountId: string): string {
  return `${PC_CHOICE_KEY}.${encodeURIComponent(accountId)}`;
}

function readChoice(accountId: string | null): ChosenPc | null {
  if (accountId === null) return null;
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(pcChoiceStorageKey(accountId)) ?? 'null');
    if (!raw || typeof raw !== 'object') return null;
    const { id, name } = raw as Record<string, unknown>;
    return typeof id === 'string' && id && typeof name === 'string' ? { id, name } : null;
  } catch {
    return null;
  }
}

/**
 * Which of the account's PCs this device controls. `null` means nobody picked one: the API then uses its default, and no
 * request names a PC. A change of PC first lets everything of the previous one go (`onLeave`), and only then the id moves.
 */
@Injectable({ providedIn: 'root' })
export class PcChoice {
  private readonly session = inject(SessionState);
  private readonly listeners = new Set<PcLeaveListener>();
  private readonly turns = signal(0);
  private readonly held = linkedSignal<string | null, ChosenPc | null>({
    source: () => this.session.accountId(),
    computation: (accountId) => readChoice(accountId),
  });
  private readonly gone = linkedSignal<string | null, ChosenPc | null>({
    source: () => this.session.accountId(),
    computation: () => null,
  });
  private releasing: Promise<void> | null = null;

  readonly current = this.held.asReadonly();
  readonly id = computed(() => this.held()?.id ?? null);
  /** The chosen PC that no longer exists, until the person dismisses the notice or picks another one. */
  readonly removed = this.gone.asReadonly();
  /** Changes with the account and with the PC: an answer asked under another scope belongs to neither. */
  readonly scope = computed(() => `${this.turns()}:${this.session.accountId() ?? ''}`);

  /** The releases still on their way to the previous PC; `null` when there is nothing to wait for. */
  get leaving(): Promise<void> | null {
    return this.releasing;
  }

  onLeave(listener: PcLeaveListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** `samePc`: this PC already gets the commands, so the choice is only stored and nothing is interrupted. */
  choose(pc: ChosenPc, options: { readonly samePc?: boolean } = {}): void {
    const accountId = this.session.accountId();
    if (accountId === null) return;
    if (options.samePc === true || pc.id === this.id()) this.store(accountId, pc);
    else this.move(accountId, pc);
    this.gone.set(null);
  }

  /** The chosen PC was removed from the account: back to the default. */
  forget(): void {
    const accountId = this.session.accountId();
    const previous = this.held();
    if (accountId === null || previous === null) return;
    this.move(accountId, null);
    this.gone.set(previous);
  }

  dismissRemoved(): void {
    this.gone.set(null);
  }

  private move(accountId: string, pc: ChosenPc | null): void {
    this.leave();
    this.store(accountId, pc);
    this.turns.update((turn) => turn + 1);
  }

  private store(accountId: string, pc: ChosenPc | null): void {
    this.held.set(pc && { id: pc.id, name: pc.name });
    try {
      const key = pcChoiceStorageKey(accountId);
      if (pc) localStorage.setItem(key, JSON.stringify({ id: pc.id, name: pc.name }));
      else localStorage.removeItem(key);
    } catch {
      // No storage: the choice lasts while the page is open.
    }
  }

  private leave(): void {
    const releases: Promise<unknown>[] = this.releasing ? [this.releasing] : [];
    for (const listener of [...this.listeners]) {
      try {
        const release = listener();
        if (release) releases.push(release);
      } catch {
        // One listener that fails must not keep the others attached to the previous PC.
      }
    }
    if (releases.length === 0) return;
    const wait = new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, PC_LEAVE_TIMEOUT_MS);
      void Promise.allSettled(releases).then(() => {
        clearTimeout(timer);
        resolve();
      });
    }).then(() => {
      if (this.releasing === wait) this.releasing = null;
    });
    this.releasing = wait;
  }
}
