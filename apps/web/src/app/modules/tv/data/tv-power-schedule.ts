import { Injectable, Injector, computed, inject, signal } from '@angular/core';
import { PhoneSchedule } from './transport/phone-schedule';
import { type PhoneTv, PhoneTvs, isPhoneTv } from './transport/phone-tvs';
import { TvAccess } from './tv-access';
import { TvApi, type TvPowerSchedule, type TvPowerScheduleResponse } from './tv-api';
import { type TvFailure, describeFailure } from './tv-errors';
import { TvStore } from './tv-store';

/** Who turns the TV off at the time: the server with the agent of the computer, or this phone. */
export type PowerKeeper = 'computer' | 'phone';

/**
 * The timer that turns the TV in use off, kept by one side only. The computer keeps it while its agent is online. Without
 * a computer, or with it off, this phone does, if it reaches the TV. When the side changes, the timer leaves the old one
 * first: if that cannot be confirmed, the new one is not set.
 */
@Injectable({ providedIn: 'root' })
export class TvPowerSchedules {
  private readonly store = inject(TvStore);
  private readonly access = inject(TvAccess);
  /** The client of the server is only looked up when the timer changes sides. */
  private readonly injector = inject(Injector);
  private readonly phones = inject(PhoneTvs);
  private readonly phone = inject(PhoneSchedule);

  /** What this phone keeps of the TV `tvId`. */
  private readonly read = signal<(TvPowerScheduleResponse & { readonly tvId: string }) | null>(
    null,
  );
  private reading = 0;

  private readonly here = computed(() => {
    const read = this.read();
    return read && read.tvId === this.store.selectedTv()?.id ? read : null;
  });

  /** No agent carries the timer of the TV in use: it has no computer, or the server says that it is off. */
  private readonly alone = computed(() => {
    const tv = this.store.selectedTv();
    return tv !== null && (isPhoneTv(tv.id) || tv.appOnly === true || !tv.online);
  });

  /** The TV in use, when this phone reaches it and its family turns off. */
  private readonly reached = computed(() => {
    const tv = this.phones.find(this.store.selectedTv()?.id);
    return tv?.status.reachable && tv.features.includes('powerOff') ? tv : null;
  });

  /** Who would keep a timer set now; `null` when nobody can. */
  readonly keeper = computed<PowerKeeper | null>(() => {
    if (this.store.canSchedulePowerOff()) return 'computer';
    return this.access.power() && this.alone() && this.reached() && this.phone.present
      ? 'phone'
      : null;
  });

  /** What it takes for somebody to keep one: an `update` of this app or the `computer` on. */
  readonly missing = computed<'computer' | 'update' | null>(() => {
    if (this.keeper() || !this.access.power() || !this.alone()) return null;
    if (this.reached() && !this.phone.present) return 'update';
    const tv = this.store.selectedTv();
    return tv && !isPhoneTv(tv.id) && !tv.appOnly ? 'computer' : null;
  });

  readonly active = computed<TvPowerSchedule | null>(
    () => this.here()?.active ?? this.store.powerSchedule(),
  );
  /** Who keeps the timer that waits. */
  readonly activeKeeper = computed<PowerKeeper | null>(() => {
    if (this.here()?.active) return 'phone';
    return this.store.powerSchedule() ? 'computer' : null;
  });
  /** The last one that ended, on either side. */
  readonly last = computed<TvPowerSchedule | null>(() => {
    const mine = this.here()?.last ?? null;
    const server = this.store.lastPowerSchedule();
    if (!mine || !server) return mine ?? server;
    return Date.parse(mine.dueAtUtc) > Date.parse(server.dueAtUtc) ? mine : server;
  });

  async refresh(): Promise<void> {
    await Promise.all([this.store.refreshPowerSchedule(), this.refreshPhone()]);
  }

  private async refreshPhone(): Promise<void> {
    const tv = this.paired();
    const asked = ++this.reading;
    const read = tv ? { tvId: tv.tvId, ...(await this.phone.read(tv)) } : null;
    if (asked === this.reading) this.read.set(read);
  }

  private paired(): PhoneTv | null {
    return this.phone.present ? this.phones.find(this.store.selectedTv()?.id) : null;
  }

  async save(dueAtUtc: string, timeZone: string): Promise<TvFailure | null> {
    const tv = this.reached();
    const failure =
      this.keeper() === 'phone' && tv
        ? await this.keepHere(tv, dueAtUtc)
        : await this.keepInServer(dueAtUtc, timeZone);
    await this.refreshPhone();
    return failure;
  }

  private async keepInServer(dueAtUtc: string, timeZone: string): Promise<TvFailure | null> {
    const tv = this.paired();
    const before = this.here()?.active;
    if (tv && before) {
      const kept = await this.phone.cancel(tv);
      if (kept) return kept;
    }
    const failure = await this.store.savePowerSchedule(dueAtUtc, timeZone);
    if (failure && tv && before) await this.phone.set(tv, before.dueAtUtc);
    return failure;
  }

  private async keepHere(tv: PhoneTv, dueAtUtc: string): Promise<TvFailure | null> {
    if (isPhoneTv(tv.tvId)) return this.phone.set(tv, dueAtUtc);
    const api = this.injector.get(TvApi);
    let before: TvPowerSchedule | null;
    try {
      // Asked now, and not taken from the screen: another device may have set one.
      before = (await api.powerSchedule()).active;
      if (before?.status === 'dispatching') {
        await this.store.refreshPowerSchedule();
        return sending();
      }
      if (before) await api.cancelPowerSchedule(before.version);
    } catch (error) {
      return describeFailure(error);
    }
    const failure = await this.phone.set(tv, dueAtUtc);
    if (failure && before) await this.giveBack(before);
    if (before) await this.store.refreshPowerSchedule();
    return failure;
  }

  private async giveBack(before: TvPowerSchedule): Promise<void> {
    try {
      await this.injector.get(TvApi).savePowerSchedule(before.dueAtUtc, before.timeZone, null);
    } catch {
      // The screen shows that there is none.
    }
  }

  /** Cancels it wherever it is. */
  async cancel(): Promise<TvFailure | null> {
    const tv = this.paired();
    let failure = tv && this.here()?.active ? await this.phone.cancel(tv) : null;
    if (!failure && this.store.powerSchedule()) failure = await this.store.cancelPowerSchedule();
    await this.refreshPhone();
    return failure;
  }
}

function sending(): TvFailure {
  return {
    kind: 'schedule-changed',
    message: $localize`:@@tv.power.schedule.sending:O desligamento agendado já começou.`,
    retryAfterSeconds: null,
    help: 'unknown',
  };
}
