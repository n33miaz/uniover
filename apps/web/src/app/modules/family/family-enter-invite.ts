import { HttpClient, HttpHeaders } from '@angular/common/http';
import { DestroyRef, Injectable, inject } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { IDEMPOTENCY_HEADER, keepsKeyAfter } from '../../core/api/idempotency';
import type { components } from '../../core/api/generated/schema';
import { problemOf } from '../../core/auth/api-problem';
import { isPublicScreen } from '../../core/auth/public-screens';
import { APP_CONFIG } from '../../core/config/app-config';
import { uuidV7 } from '../../core/offline-queue/uuid-v7';
import { UnsavedWork } from '../../core/pwa/unsaved-work';
import type { OldThing } from './family-enter-links';

export type FamilyInvitePreview = components['schemas']['HouseholdInvitePreviewResponse'];

const INVITES = `${APP_CONFIG.apiBase}/v1/identity/household/invites`;

/** The link in the hands of the person: the address it came by, its secret and what else it said. */
interface InHand {
  readonly path: string;
  readonly secret: string;
  readonly about: string | null;
}

/** The screens the person goes through until accepting: the one of the link, the sign-in and the question of the name. */
function onTheWay(url: string, own: string): boolean {
  const path = url.split(/[?#]/)[0];
  if (path === own.split('?')[0]) return url.startsWith(own);
  return path === '/boas-vindas' || isPublicScreen(path);
}

/**
 * The link while the person signs in, whatever the address it came by. The secret lives only in the memory of this page: every
 * way into the app navigates without a reload, and no automatic reload happens while it waits. It goes with the final answer,
 * or when the person leaves for another screen.
 */
@Injectable({ providedIn: 'root' })
export class FamilyEnterInvite {
  private readonly http = inject(HttpClient);
  #link: InHand | null = null;
  /** One for each acceptance: a repetition after no answer finds the first one done, and not a link already used. */
  private key = uuidV7();

  constructor() {
    inject(DestroyRef).onDestroy(inject(UnsavedWork).register(() => this.#link !== null, 'secret'));
    inject(Router)
      .events.pipe(takeUntilDestroyed())
      .subscribe((event) => {
        if (!(event instanceof NavigationEnd) || !this.#link) return;
        if (!onTheWay(event.urlAfterRedirects, this.#link.path)) this.forget();
      });
  }

  keep(link: InHand): void {
    this.#link = link;
    this.key = uuidV7();
  }

  /** The link that came by this address, or `null`: the one of another address is not for this page. */
  read(path: string): InHand | null {
    return this.#link?.path === path ? this.#link : null;
  }

  forget(): void {
    this.#link = null;
  }

  /** What the link gives. Only for who has a session. */
  preview(): Promise<FamilyInvitePreview> {
    return firstValueFrom(
      this.http.post<FamilyInvitePreview>(`${INVITES}/preview`, { token: this.#link?.secret }),
    );
  }

  /** Accepts a link from before the family, by the route of its module. */
  acceptThing({ url, body }: OldThing): Promise<unknown> {
    return firstValueFrom(this.http.post(url, body(this.#link!.secret)));
  }

  async accept(): Promise<void> {
    const headers = new HttpHeaders({ [IDEMPOTENCY_HEADER]: this.key });
    try {
      await firstValueFrom(
        this.http.post(`${INVITES}/accept`, { token: this.#link?.secret }, { headers }),
      );
    } catch (error) {
      const problem = problemOf(error);
      if (!keepsKeyAfter(problem?.status ?? 0, problem?.kind ?? '')) this.key = uuidV7();
      throw error;
    }
  }
}
