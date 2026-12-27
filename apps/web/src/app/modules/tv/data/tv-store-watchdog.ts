import { computed, signal } from '@angular/core';
import { type TvWatchdog, clockText } from './tv-types';

// O vigia do agente tem 4 min para religar o controle; o aviso dura um pouco mais que isso.
const REPAIR_NOTE_MAX_MS = 5 * 60_000;

/**
 * What the agent last said about repairing the remote of the TV, and the note the screen shows about it. A repair that
 * started and never reported its end is forgotten after a while.
 */
export class TvStoreWatchdog {
  private readonly _entry = signal<TvWatchdog | null>(null);
  private timer: ReturnType<typeof setTimeout> | undefined;

  /** `currentAccount`: what the store holds still belongs to the account of the session. */
  constructor(private readonly currentAccount: () => boolean) {}

  readonly entry = computed(() => (this.currentAccount() ? this._entry() : null));

  /** "controle religado às HH:MM" quando o vigia consertou o serviço; `null` sem evento recente. */
  readonly note = computed<string | null>(() => {
    const entry = this.entry();
    if (!entry) return null;
    const time = clockText(entry.at);
    if (!time) return null;
    if (entry.kind === 'repaired' || entry.kind === 'recovered') {
      return $localize`:@@tv.watchdog.repaired:controle religado às ${time}:time:`;
    }
    if (entry.kind === 'repair_failed') {
      return $localize`:@@tv.watchdog.failed:reparo do controle falhou às ${time}:time:`;
    }
    if (entry.kind === 'repair_started') {
      return $localize`:@@tv.watchdog.repairing:Religando o controle da TV (pode levar alguns minutos)`;
    }
    return null;
  });

  receive(entry: TvWatchdog): void {
    this._entry.set(entry);
    this.updateTimer(entry);
  }

  clear(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    this._entry.set(null);
  }

  private updateTimer(entry: TvWatchdog): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (entry.kind !== 'repair_started') return;
    this.timer = setTimeout(() => {
      if (this._entry()?.kind === 'repair_started') this._entry.set(null);
      this.timer = undefined;
    }, REPAIR_NOTE_MAX_MS);
  }
}
