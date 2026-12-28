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

export type FamilyInvitePreview = components['schemas']['HouseholdInvitePreviewResponse'];

/** The address of the page that accepts the link, always without the secret: it is what the history and `next` keep. */
export const FAMILY_ENTER_PATH = '/convite?m=familia';

const INVITES = `${APP_CONFIG.apiBase}/v1/identity/household/invites`;

/** The screens the person goes through until accepting: the one of the link, the sign-in and the question of the name. */
function onTheWay(url: string): boolean {
  const path = url.split(/[?#]/)[0];
  if (path === '/convite') return url.startsWith(FAMILY_ENTER_PATH);
  return path === '/boas-vindas' || isPublicScreen(path);
}

/**
 * The link of a family while the person signs in. Like the ones of the TV and of the PC, the secret lives only in the memory
 * of this page: every way into the app navigates without a reload, and no automatic reload happens while it waits. It goes
 * with the final answer, or when the person leaves for another screen.
 */
@Injectable({ providedIn: 'root' })
export class FamilyEnterInvite {
  private readonly http = inject(HttpClient);
  #secret: string | null = null;
  /** One for each acceptance: a repetition after no answer finds the first one done, and not a link already used. */
  private key = uuidV7();

  constructor() {
    inject(DestroyRef).onDestroy(
      inject(UnsavedWork).register(() => this.#secret !== null, 'secret'),
    );
    inject(Router)
      .events.pipe(takeUntilDestroyed())
      .subscribe((event) => {
        if (event instanceof NavigationEnd && !onTheWay(event.urlAfterRedirects)) this.forget();
      });
  }

  keep(secret: string): void {
    this.#secret = secret;
    this.key = uuidV7();
  }

  read(): string | null {
    return this.#secret;
  }

  forget(): void {
    this.#secret = null;
  }

  /** What the link gives. Only for who has a session. */
  preview(): Promise<FamilyInvitePreview> {
    return firstValueFrom(
      this.http.post<FamilyInvitePreview>(`${INVITES}/preview`, { token: this.#secret }),
    );
  }

  async accept(): Promise<void> {
    const headers = new HttpHeaders({ [IDEMPOTENCY_HEADER]: this.key });
    try {
      await firstValueFrom(
        this.http.post(`${INVITES}/accept`, { token: this.#secret }, { headers }),
      );
    } catch (error) {
      const problem = problemOf(error);
      if (!keepsKeyAfter(problem?.status ?? 0, problem?.kind ?? '')) this.key = uuidV7();
      throw error;
    }
  }
}
