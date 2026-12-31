import type { HttpErrorResponse } from '@angular/common/http';
import { Injectable } from '@angular/core';
import { type Observable, firstValueFrom, tap } from 'rxjs';
import { problemOf } from '../../../core/auth/api-problem';

/** `type` (suffix) of the 404 for a record that is now another TV, whose id comes in `tvId`. */
export const TV_JOINED_PROBLEM = 'tv-joined';

/**
 * A request for a record that was joined to another TV: the list says where everything of it goes, so it is read again, once for
 * each TV, and nobody shows the error meanwhile.
 */
@Injectable({ providedIn: 'root' })
export class TvJoined {
  private readonly asked = new Set<string>();
  private reading = 0;
  private readonly followed = new WeakSet<object>();
  /** Reads the list of TVs again; the store sets it. */
  relist: (() => Promise<void>) | null = null;

  /** The list was read again because of this failure, or was on its way when it came: there is nothing to tell the person. */
  follows(error: unknown): boolean {
    return typeof error === 'object' && error !== null && this.followed.has(error);
  }

  /** The first value of `request`, looking at its failure on the way. */
  send<T>(request: Observable<T>): Promise<T> {
    return firstValueFrom(request.pipe(tap({ error: (error: unknown) => this.note(error) })));
  }

  private note(error: unknown): void {
    if (problemOf(error)?.kind !== TV_JOINED_PROBLEM || !this.relist) return;
    const { error: body } = error as HttpErrorResponse;
    const into = String((body as { tvId?: unknown }).tvId);
    const first = !this.asked.has(into);
    if (first || this.reading > 0) this.followed.add(error as HttpErrorResponse);
    if (!first) return;
    this.asked.add(into);
    this.reading++;
    void this.relist().finally(() => this.reading--);
  }
}
