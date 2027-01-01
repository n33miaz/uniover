import { DOCUMENT } from '@angular/common';
import { HttpClient } from '@angular/common/http';
import { Injectable, computed, inject, linkedSignal } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { problemOf } from '../auth/api-problem';
import { APP_CONFIG } from '../config/app-config';
import { SessionState } from '../session/session-state';

/** What this device keeps, per account: whether the API has the module on, and the day it said so. Nothing about a unit. */
const PREFIX = 'uniover.climate.v1.';

interface Answer {
  readonly day: string;
  readonly on: boolean;
}

const today = () => new Date().toLocaleDateString('sv');

/**
 * Whether the API has the air conditioners on (every route answers 404 while they are off). "On" is
 * asked at most once a day and shown meanwhile, so the card does not blink; "off" lasts until the app starts again, so a
 * module turned on later shows up. The screen of the module corrects the answer with what it reads.
 */
@Injectable({ providedIn: 'root' })
export class ClimateAvailability {
  private readonly http = inject(HttpClient);
  private readonly session = inject(SessionState);
  private readonly win = inject(DOCUMENT).defaultView;
  private readonly answer = linkedSignal<string | null, Answer | null>({
    source: () => this.session.accountId(),
    computation: (account) => this.read(account),
  });
  /** The account whose question is on its way. */
  private asking: string | null = null;

  readonly available = computed(() => this.answer()?.on === true);

  async ask(): Promise<void> {
    const account = this.session.accountId();
    if (account === null || account === this.asking || this.answer()?.day === today()) return;
    this.asking = account;
    let on: boolean | null = true;
    try {
      await firstValueFrom(this.http.get(`${APP_CONFIG.apiBase}/v1/climate/units`));
    } catch (error) {
      on = problemOf(error)?.status === 404 ? false : null;
    }
    if (this.asking === account) this.asking = null;
    if (on !== null && this.session.accountId() === account) this.tell(on);
  }

  /** The module is on or off, as the API has just said. */
  tell(on: boolean): void {
    const account = this.session.accountId();
    const answer = { day: today(), on };
    this.answer.set(answer);
    if (account === null) return;
    try {
      this.win?.localStorage.setItem(PREFIX + account, JSON.stringify(answer));
    } catch {
      // No storage: the answer lasts until the page is reloaded.
    }
  }

  /** What an earlier start found out. An "off" is not taken from there: this start asks again. */
  private read(account: string | null): Answer | null {
    if (account === null) return null;
    try {
      const saved = JSON.parse(
        this.win?.localStorage.getItem(PREFIX + account) ?? 'null',
      ) as Partial<Answer> | null;
      return typeof saved?.day === 'string' && saved.on === true
        ? { day: saved.day, on: true }
        : null;
    } catch {
      return null;
    }
  }
}
