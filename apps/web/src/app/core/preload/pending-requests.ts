import { HttpInterceptorFn } from '@angular/common/http';
import { FactoryProvider, Injectable, inject } from '@angular/core';
import { finalize } from 'rxjs';
import { FETCH_FN } from '../auth/auth-api';

/** The requests to the API that still have no answer. */
@Injectable({ providedIn: 'root' })
export class PendingRequests {
  private count = 0;
  private announceFirst!: () => void;
  /** Resolves when the first request of this visit leaves. */
  readonly first = new Promise<void>((resolve) => (this.announceFirst = resolve));
  private waiting: (() => void)[] = [];

  /** Resolves when every request has ended; at once when there is none. */
  settled(): Promise<void> {
    return this.count === 0
      ? Promise.resolve()
      : new Promise((resolve) => this.waiting.push(resolve));
  }

  get any(): boolean {
    return this.count > 0;
  }

  begin(): void {
    this.count++;
    this.announceFirst();
  }

  end(): void {
    this.count--;
    if (this.count > 0) return;
    for (const resolve of this.waiting.splice(0)) resolve();
  }
}

export const pendingRequestsInterceptor: HttpInterceptorFn = (request, next) => {
  const pending = inject(PendingRequests);
  pending.begin();
  return next(request).pipe(finalize(() => pending.end()));
};

/** The session talks to the API with `fetch`, outside the interceptors: its requests count the same way. */
export const COUNTED_SESSION_FETCH: FactoryProvider = {
  provide: FETCH_FN,
  useFactory: (): typeof fetch => {
    const pending = inject(PendingRequests);
    return (input, init) => {
      const answer = globalThis.fetch(input, init);
      pending.begin();
      return answer.finally(() => pending.end());
    };
  },
};
