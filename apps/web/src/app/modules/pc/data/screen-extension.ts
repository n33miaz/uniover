import { HttpErrorResponse } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { TimeoutError, firstValueFrom, timeout } from 'rxjs';
import { PcHttp } from '../../../core/direct/pc-http';

/** How long the server may take to answer before the request counts as lost: there is time left to ask again. */
export const EXTEND_TIMEOUT_MS = 8_000;

/** Asks the server to check the permission again and let the open screen session go on, without a new offer. */
@Injectable({ providedIn: 'root' })
export class ScreenExtension {
  private readonly http = inject(PcHttp);

  /** For how long (ms) the session is good from now on. */
  async extend(sessionId: string, parentSessionId: string): Promise<number> {
    const answer = await firstValueFrom(
      this.http
        .post<unknown>(`rtc/${encodeURIComponent(sessionId)}/extend`, { parentSessionId })
        .pipe(timeout(EXTEND_TIMEOUT_MS)),
    );
    const seconds = (answer as { expiresInSeconds?: unknown } | null)?.expiresInSeconds;
    if (typeof seconds !== 'number' || !(seconds > 0)) throw new Error('extension out of format');
    return seconds * 1000;
  }
}

/**
 * What a failed extension means. `refused`: the account, the login or this device may not see the screen any more. `retry`:
 * the server or the PC is away for a moment. `unsupported`: a server or a PC from before the extension, or a session they do
 * not know; the session is renewed with a new offer.
 */
export function extensionFailure(error: unknown): 'refused' | 'retry' | 'unsupported' {
  if (error instanceof TimeoutError) return 'retry';
  if (!(error instanceof HttpErrorResponse)) return 'unsupported';
  if (error.status === 403) return 'refused';
  const passing = error.status === 0 || error.status === 401 || error.status === 429;
  return passing || error.status >= 500 ? 'retry' : 'unsupported';
}
