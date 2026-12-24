import { DOCUMENT } from '@angular/common';
import { Injectable, inject } from '@angular/core';
import {
  type UniOverScheduleTimer,
  readUniOverSchedule,
} from '../../../../core/native/native-plugins';
import type { TvPowerSchedule, TvPowerScheduleResponse } from '../tv-api';
import { type TvFailure, describeFailure } from '../tv-errors';
import { phoneCommandFailure, phoneErrorCode } from './phone-errors';
import type { PhoneTv } from './phone-tvs';

/** The timers the app keeps in this phone, in the shape of the ones of the server. */
@Injectable({ providedIn: 'root' })
export class PhoneSchedule {
  private readonly win = inject(DOCUMENT).defaultView;

  /** This version of the app turns a TV off by itself at a time. */
  get present(): boolean {
    return this.plugin !== null;
  }

  private get plugin() {
    return this.win && readUniOverSchedule(this.win);
  }

  /** Nothing when the app has no timers or does not answer. */
  async read(tv: PhoneTv): Promise<TvPowerScheduleResponse> {
    try {
      const timers = await this.plugin?.get({ id: tv.nativeId });
      return { active: shapeOf(tv, timers?.active), last: shapeOf(tv, timers?.last) };
    } catch {
      return { active: null, last: null };
    }
  }

  set(tv: PhoneTv, dueAtUtc: string): Promise<TvFailure | null> {
    return this.ask(() => this.plugin?.set({ id: tv.nativeId, dueAt: Date.parse(dueAtUtc) }));
  }

  cancel(tv: PhoneTv): Promise<TvFailure | null> {
    return this.ask(() => this.plugin?.cancel({ id: tv.nativeId }));
  }

  private async ask(work: () => Promise<unknown> | undefined): Promise<TvFailure | null> {
    try {
      await work();
      return null;
    } catch (error) {
      return failureOf(phoneErrorCode(error));
    }
  }
}

function shapeOf(tv: PhoneTv, timer?: UniOverScheduleTimer | null): TvPowerSchedule | null {
  if (!timer) return null;
  const waits = timer.state === 'pending' || timer.state === 'sending';
  return {
    id: `${tv.tvId}:${timer.dueAt}`,
    dueAtUtc: new Date(timer.dueAt).toISOString(),
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    status: timer.state === 'pending' ? 'pending' : waits ? 'dispatching' : 'completed',
    result: waits ? null : timer.state,
    reason: null,
    version: 0,
  };
}

function failureOf(code: string): TvFailure {
  const message =
    code === 'no_alarm'
      ? $localize`:@@tv.power.schedule.no-alarm:Permita "Alarmes e lembretes" para o app nas configurações do Android.`
      : code === 'permission'
        ? $localize`:@@tv.power.schedule.no-local-network:Permita que o app acesse a rede local nas configurações do Android.`
        : code === 'busy'
          ? $localize`:@@tv.power.schedule.sending:O desligamento agendado já começou.`
          : null;
  if (message === null) return describeFailure(phoneCommandFailure(code));
  return { kind: 'unknown', message, retryAfterSeconds: null, help: 'unknown' };
}
