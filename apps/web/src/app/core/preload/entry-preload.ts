import { DOCUMENT } from '@angular/common';
import { Injectable, InjectionToken, Injector, effect, inject } from '@angular/core';
import { SignOutMark } from '../auth/sign-out-mark';
import { SessionState } from '../session/session-state';
import { MODULE_CHUNKS, addressParts, chunksOf, loadTogether } from './module-chunks';
import { PendingRequests } from './pending-requests';

const LOGIN = 'entrar';

/** The code of Início, with the app shell around it, asked for together. */
export const LOAD_HOME = new InjectionToken<() => void>('LOAD_HOME', {
  providedIn: 'root',
  factory: () => () =>
    void loadTogether([() => import('../layout/app-shell'), ...chunksOf('/', MODULE_CHUNKS)]),
});

/**
 * Início downloads while the session is still being confirmed, instead of after it. Only for someone who has an account
 * here (the one of the last visit, or the one whose token has just come): a visitor never downloads the app. With the
 * service worker in control the files are already on the device, and running them early would only slow the start.
 */
@Injectable({ providedIn: 'root' })
export class EntryPreload {
  private readonly session = inject(SessionState);
  private readonly signOut = inject(SignOutMark);
  private readonly load = inject(LOAD_HOME);
  private readonly requests = inject(PendingRequests);
  private readonly injector = inject(Injector);
  private readonly win = inject(DOCUMENT).defaultView;

  start(): void {
    if (!this.win || this.win.navigator.serviceWorker?.controller) return;
    const [area] = addressParts(this.win.location.pathname);
    const signingIn = area === LOGIN;
    if (area !== undefined && !signingIn) return;
    const watching = effect(
      () => {
        const known = signingIn
          ? this.session.isAuthenticated()
          : this.session.accountId() !== null;
        if (!known || this.signOut.isSet()) return;
        watching.destroy();
        // Running this code takes the processor: the request that confirms the session leaves first.
        void this.requests.first.then(() => this.load());
      },
      { injector: this.injector },
    );
  }
}
