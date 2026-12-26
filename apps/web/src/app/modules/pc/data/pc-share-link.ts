import { DestroyRef, Injectable, InjectionToken, inject } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router } from '@angular/router';
import { isPublicScreen } from '../../../core/auth/public-screens';
import { UnsavedWork } from '../../../core/pwa/unsaved-work';
import { type PcScope, readScopes } from './pc-scopes';

/** The address of the page that accepts the link, always without the secret: it is what the history and `next` keep. */
export const PC_JOIN_PATH = '/pc/convite';

/** How long a name written in a link may be: the link is not proof of anything, so it never fills the screen. */
export const PC_LINK_NAME_MAX = new InjectionToken<number>('PC_LINK_NAME_MAX', {
  providedIn: 'root',
  factory: () => 60,
});

/** What the link says about the computer, for the person to read before accepting. The API answers only after. */
export interface PcLinkAbout {
  readonly pc: string;
  readonly owner: string;
  readonly scopes: readonly PcScope[];
}

export interface PcLink {
  readonly secret: string;
  /** `null`: the link does not say, or what it says cannot be read. The secret still works. */
  readonly about: PcLinkAbout | null;
}

/** The secret (Base64Url of 32 bytes, as the server makes it) and, after a dot, what the link says about the computer. */
const FRAGMENT = /^([A-Za-z0-9_-]{20,64})(?:\.([A-Za-z0-9_-]+))?$/;

/** `null`: this is not a link that shares a computer. */
export function readPcLink(fragment: string, nameMax: number): PcLink | null {
  const parts = FRAGMENT.exec(fragment);
  return parts && { secret: parts[1], about: readAbout(parts[2], nameMax) };
}

function readAbout(text: string | undefined, nameMax: number): PcLinkAbout | null {
  if (!text) return null;
  try {
    const bytes = Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), (char) =>
      char.charCodeAt(0),
    );
    const about: unknown = JSON.parse(new TextDecoder().decode(bytes));
    if (!about || typeof about !== 'object') return null;
    const { pc, owner, scopes } = about as Record<string, unknown>;
    if (typeof pc !== 'string' || typeof owner !== 'string') return null;
    const name = (value: string) => value.replace(/\s+/g, ' ').trim().slice(0, nameMax);
    if (!name(pc) || !name(owner)) return null;
    return { pc: name(pc), owner: name(owner), scopes: readScopes(scopes) };
  } catch {
    return null;
  }
}

/** The screens the person goes through until accepting: the one of the link, the sign-in and the question of the name. */
function onTheWay(url: string): boolean {
  const path = url.split(/[?#]/)[0];
  return path === PC_JOIN_PATH || path === '/boas-vindas' || isPublicScreen(path);
}

/**
 * The link that shares a computer, while the person signs in. Like the one of the TV it lives only in the memory of this
 * page: every way into the app navigates without a reload, and no automatic reload happens while it waits. It goes with the
 * final answer, or when the person leaves for another screen.
 */
@Injectable({ providedIn: 'root' })
export class PcShareLinkInHand {
  #link: PcLink | null = null;

  constructor() {
    inject(DestroyRef).onDestroy(inject(UnsavedWork).register(() => this.#link !== null, 'secret'));
    inject(Router)
      .events.pipe(takeUntilDestroyed())
      .subscribe((event) => {
        if (event instanceof NavigationEnd && !onTheWay(event.urlAfterRedirects)) this.forget();
      });
  }

  keep(link: PcLink): void {
    this.#link = link;
  }

  read(): PcLink | null {
    return this.#link;
  }

  forget(): void {
    this.#link = null;
  }
}
