import { DOCUMENT } from '@angular/common';
import { HttpClient } from '@angular/common/http';
import { computed, inject, linkedSignal } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { problemOf } from '../auth/api-problem';
import { APP_CONFIG } from '../config/app-config';
import { SessionState } from '../session/session-state';

interface Answer {
  readonly day: string;
  readonly on: boolean;
}

const today = () => new Date().toLocaleDateString('sv');

/**
 * Whether the API has something of a module for the account (every route answers 404 while the module is off). "On" is asked
 * at most once a day and shown meanwhile, so the card does not blink; "off" lasts until the app starts again. The screen of
 * the module corrects the answer with what it reads. This device keeps, per account, only the answer and its day.
 */
export abstract class DailyAnswer<T = unknown> {
  protected abstract readonly prefix: string;
  /** After `/api/v1/`. */
  protected abstract readonly path: string;
  private readonly http = inject(HttpClient);
  protected readonly session = inject(SessionState);
  protected readonly win = inject(DOCUMENT).defaultView;
  private readonly answer = linkedSignal<string | null, Answer | null>({
    source: () => this.session.accountId(),
    computation: (account) => this.read(account),
  });
  /** The question on its way, and the account it is about. */
  private asking: { readonly account: string; readonly done: Promise<void> } | null = null;

  readonly available = computed(() => this.answer()?.on === true);

  /** What an answer of the route says. */
  protected abstract isOn(body: T): boolean;

  /** Ends when the answer is in, also for who asks while the question is on its way. */
  ask(): Promise<void> {
    const account = this.session.accountId();
    if (account === null || this.answer()?.day === today()) return Promise.resolve();
    if (this.asking?.account !== account) this.asking = { account, done: this.fetch(account) };
    return this.asking.done;
  }

  private async fetch(account: string): Promise<void> {
    let on: boolean | null;
    try {
      on = this.isOn(
        await firstValueFrom(this.http.get<T>(`${APP_CONFIG.apiBase}/v1/${this.path}`)),
      );
    } catch (error) {
      on = problemOf(error)?.status === 404 ? false : null;
    }
    if (this.asking?.account === account) this.asking = null;
    if (on !== null && this.session.accountId() === account) this.tell(on);
  }

  /** It is on or off, as the API has just said. */
  tell(on: boolean): void {
    const account = this.session.accountId();
    const answer = { day: today(), on };
    this.answer.set(answer);
    if (account === null) return;
    try {
      this.win?.localStorage.setItem(this.prefix + account, JSON.stringify(answer));
    } catch {
      // No storage: the answer lasts until the page is reloaded.
    }
  }

  /** What an earlier start found out. An "off" is not taken from there: this start asks again. */
  private read(account: string | null): Answer | null {
    if (account === null) return null;
    try {
      const saved = JSON.parse(
        this.win?.localStorage.getItem(this.prefix + account) ?? 'null',
      ) as Partial<Answer> | null;
      return typeof saved?.day === 'string' && saved.on === true
        ? { day: saved.day, on: true }
        : null;
    } catch {
      return null;
    }
  }
}
