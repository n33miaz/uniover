import { Injectable, signal } from '@angular/core';
import type { AdbPermission } from './tv-types';

/** Quanto tempo o "Pronto" fica à vista, e o recado de que o registro foi apagado. */
export const ADB_DONE_MS = 4000;
export const ADB_CLEARED_MS = 8000;
/** O motivo do agente quando o registro foi apagado (pareamento novo com outro aparelho no endereço). */
export const ADB_CLEARED_REASON = 'registration_cleared';

/** Os recados passageiros da permissão do ADB: o "Pronto" e o de que o registro foi apagado. */
@Injectable({ providedIn: 'root' })
export class TvAdbPermissionNotices {
  /** A TV acabou de aceitar: um "Pronto" curto. */
  readonly done = signal(false);
  /** O registro da permissão foi apagado porque a TV mudou (pareamento novo): um recado calmo, por alguns segundos. */
  readonly cleared = signal(false);

  private doneTimer: ReturnType<typeof setTimeout> | undefined;
  private clearedTimer: ReturnType<typeof setTimeout> | undefined;
  /** O recado do registro apagado já foi dado para este motivo (o estado repete o motivo a cada mensagem). */
  private clearedTold = false;

  /** O agente apagou o registro (outro aparelho no endereço, no pareamento novo): a pessoa fica sabendo, uma vez. */
  tellIfCleared(value: AdbPermission | null | undefined, reason?: string | null): void {
    if (value !== 'missing' || reason !== ADB_CLEARED_REASON) {
      if (value) this.clearedTold = false;
      return;
    }
    if (this.clearedTold) return;
    this.clearedTold = true;
    clearTimeout(this.clearedTimer);
    this.cleared.set(true);
    this.clearedTimer = setTimeout(() => this.cleared.set(false), ADB_CLEARED_MS);
  }

  showDone(): void {
    clearTimeout(this.doneTimer);
    this.done.set(true);
    this.doneTimer = setTimeout(() => this.done.set(false), ADB_DONE_MS);
  }

  /** Some com os dois recados e esquece o que já foi dito. */
  reset(): void {
    clearTimeout(this.doneTimer);
    clearTimeout(this.clearedTimer);
    this.clearedTold = false;
    this.cleared.set(false);
    this.done.set(false);
  }
}
