import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { Injectable, Injector, inject } from '@angular/core';
import { Observable, map, tap } from 'rxjs';
import { APP_CONFIG } from '../config/app-config';
import { SessionState } from '../session/session-state';
import { PcChoice } from './pc-choice';
import { PcReturn } from './pc-return';

const BASE = `${APP_CONFIG.apiBase}/v1/pc`;

export function pcUrl(path: string): string {
  return `${BASE}/${path}`;
}

export interface PcRequestOptions {
  readonly keepalive?: boolean;
  readonly headers?: Record<string, string>;
  /** Names a PC other than the chosen one; `null` names none. */
  readonly pc?: string | null;
}

/**
 * The only door to `/v1/pc`: every request names the chosen PC here, so no call can forget it. With nothing chosen the
 * request carries no parameter. An open session keeps the PC it was opened on, whatever is chosen later: the API answers
 * 404 to a session route that names another one.
 */
@Injectable({ providedIn: 'root' })
export class PcHttp {
  private readonly injector = inject(Injector);
  private readonly choice = inject(PcChoice);
  private readonly state = inject(SessionState);
  private readonly comeback = inject(PcReturn);
  private readonly sessions = new Map<string, string>();

  get<T>(path: string, options: PcRequestOptions = {}): Observable<T> {
    if (path === 'status') return this.status<T>(options);
    return this.injector.get(HttpClient).get<T>(pcUrl(path), this.optionsOf(options));
  }

  /** The state of the PC in use, as {@link PcReturn} settles it. */
  private status<T>(options: PcRequestOptions): Observable<T> {
    const pc = options.pc === undefined ? this.choice.id() : options.pc;
    const key = `${this.state.accountId() ?? ''}:${pc ?? ''}`;
    const read = this.injector.get(HttpClient).get<T>(pcUrl('status'), this.optionsOf(options));
    return read.pipe(
      tap({
        error: (error: unknown) => {
          // The account no longer has the PC it named.
          if (error instanceof HttpErrorResponse && error.status === 404) this.comeback.giveUp();
        },
      }),
      map((body) => this.comeback.settle(key, body) as T),
    );
  }

  post<T>(path: string, body: unknown, options: PcRequestOptions = {}): Observable<T> {
    return this.injector.get(HttpClient).post<T>(pcUrl(path), body, this.optionsOf(options));
  }

  /** `namesPc` is false for an offer that is only for the TV: its computer may be another one. */
  offer<T>(body: unknown, namesPc: boolean): Observable<T> {
    const pc = namesPc ? this.choice.id() : null;
    return this.post<T>('rtc/offer', body, { pc }).pipe(
      tap((answer) => {
        const sessionId = (answer as { sessionId?: unknown } | null)?.sessionId;
        if (pc !== null && typeof sessionId === 'string') this.sessions.set(sessionId, pc);
      }),
    );
  }

  session<T>(
    sessionId: string,
    action: 'candidates' | 'usage' | 'close',
    body: unknown,
    keepalive = false,
  ): Observable<T> {
    const pc = this.sessions.get(sessionId) ?? null;
    if (action === 'close') this.sessions.delete(sessionId);
    const path = `rtc/${encodeURIComponent(sessionId)}/${action}`;
    return this.post<T>(path, body, { pc, keepalive });
  }

  private optionsOf(options: PcRequestOptions) {
    const pc = options.pc === undefined ? this.choice.id() : options.pc;
    return {
      ...(options.keepalive === true ? { keepalive: true } : {}),
      ...(options.headers ? { headers: options.headers } : {}),
      ...(pc !== null ? { params: { pcId: pc } } : {}),
    };
  }
}
