import type { Injector } from '@angular/core';
import type { components } from '../../core/api/generated/schema';
import { APP_CONFIG } from '../../core/config/app-config';
import { pcUrl } from '../../core/direct/pc-http';
import { CLOSED, type EnterRefusal } from './family-enter-refusal';

type Schemas = components['schemas'];

/** What each old route answers to who accepts. The list answers nothing that the page needs. */
export interface OldAnswers {
  readonly tv: Schemas['TvShareAccepted'];
  readonly pc: Schemas['PcShareAccepted'];
}

/**
 * What the module of the thing does with it before its screen opens (`data.received`). The routes give it: this module imports
 * from no other. `owner` is the name written in the link, or nothing.
 */
export type Received<T> = (injector: Injector, answer: T, owner: string) => Promise<void>;

/** A link from before the family, of one thing. Its route says nothing about it before it is accepted. */
export interface OldThing {
  readonly title: string;
  readonly lead: string;
  readonly url: string;
  readonly body: (secret: string) => object;
  /** The screen that opens at the end. */
  readonly end: string;
  /** The account does not use this module. */
  readonly closed: EnterRefusal;
  /** The button that accepts; without one, the link is accepted as it opens. */
  readonly button: string | null;
}

export interface EnterLink {
  /** The address of the page, always without the secret: it is what the history and `next` keep. */
  readonly path: string;
  /** The drawing of the opening that this address has, and that leaves by this mark. */
  readonly ready: string;
  readonly thing?: OldThing;
}

/** The addresses of the links, by the `data.link` of each route: the family, and the four from before it. */
export const ENTER_LINKS = {
  family: { path: '/convite?m=familia', ready: 'auth-invite' },
  /** The invite that creates an account. */
  account: { path: '/convite', ready: 'auth-invite' },
  tv: {
    path: '/tv/convite',
    ready: 'tv',
    thing: {
      title: $localize`:@@tv.join.title:Uma TV para Você`,
      lead: $localize`:@@tv.join.ask:Alguém compartilhou uma TV com você. Aceite para usar o controle com a sua conta.`,
      url: `${APP_CONFIG.apiBase}/v1/tv/share-links/accept`,
      body: (secret): Schemas['AcceptTvShareLinkRequest'] => ({ secret }),
      end: '/tv',
      closed: CLOSED.tv,
      button: $localize`:@@tv.join.accept:Aceitar a TV`,
    },
  },
  pc: {
    path: '/pc/convite',
    ready: 'pc',
    thing: {
      title: $localize`:@@pc.join.title:Um PC para Você`,
      lead: $localize`:@@pc.join.ask:Alguém compartilhou um PC com você. Aceite para usar o controle com a sua conta.`,
      url: pcUrl('share-links/accept'),
      body: (secret): Schemas['AcceptPcShareLinkRequest'] => ({ secret }),
      end: '/pc',
      closed: CLOSED.pc,
      button: $localize`:@@pc.join.accept:Aceitar o PC`,
    },
  },
  shopping: {
    path: '/compras/convite',
    ready: 'shopping',
    thing: {
      title: $localize`:@@shopping.join.title:Convite para as Compras`,
      lead: $localize`:@@shopping.join.joining:Entrando no grupo…`,
      url: `${APP_CONFIG.apiBase}/v1/shopping/group/invites/accept`,
      body: (token): Schemas['AcceptGroupInviteRequest'] => ({ token }),
      end: '/compras',
      closed: CLOSED.shopping,
      button: null,
    },
  },
} satisfies Record<string, EnterLink>;

export type EnterLinkName = keyof typeof ENTER_LINKS;

/** The longest name that a link may write on the screen: the link proves nothing. */
const NAME_MAX = 60;

/** What the link of a PC says in itself: whose it is and what it allows, besides the control. */
export interface PcAbout {
  readonly pc: string;
  readonly owner: string;
  readonly scopes: readonly string[];
}

/** Reads what comes in the link of a PC after the secret; `null` when it says nothing that can be read. */
export function readPcAbout(text: string | null): PcAbout | null {
  if (!text) return null;
  try {
    const bytes = Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), (char) =>
      char.charCodeAt(0),
    );
    const { pc, owner, scopes } = JSON.parse(new TextDecoder().decode(bytes)) as Record<
      string,
      unknown
    >;
    const name = (value: unknown) =>
      typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, NAME_MAX) : '';
    if (!name(pc) || !name(owner)) return null;
    return { pc: name(pc), owner: name(owner), scopes: Array.isArray(scopes) ? scopes : [] };
  } catch {
    return null;
  }
}
