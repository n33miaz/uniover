import { TvShortcut, TvState, parseShortcuts, parseState } from './tv-types';

/**
 * The last state seen of the TV. Each account keeps its own (`tvStateCacheKey`): the older key, with no account, did not say
 * whose state it was, and the default TV is the same for every account, so the next one would get it. Now it is only discarded.
 */
const CACHE_KEY = 'uniover.tv.last-state';
/**
 * The app icons have a key of their own (also per account, `tvIconsCacheKey`; the older one is only discarded): each may have
 * ~44 thousand characters and the state is rewritten at every volume change, so inside the state they would weigh on every
 * touch (and a full list would burst the browser quota, taking the "seen at" with it). Here they are written only when the
 * list changes, up to a cap.
 */
const ICONS_KEY = 'uniover.tv.app-icons';
/** Cap, in base64 characters, of the icons kept: about 1 MB, well below the 5 MB quota of the browser. */
export const ICONS_CACHE_MAX_CHARS = 1_000_000;

/** Where the last state seen of the TV is kept, per account (same pattern as the preferences and the chosen TV). */
export function tvStateCacheKey(accountId: string): string {
  return `${CACHE_KEY}.${encodeURIComponent(accountId)}`;
}

/** Where the app icons are kept, per account, apart from the state. */
export function tvIconsCacheKey(accountId: string): string {
  return `${ICONS_KEY}.${encodeURIComponent(accountId)}`;
}

/**
 * The stamp of the icons text that belongs to the list kept in the state (length and 32-bit FNV-1a). The two keys are written
 * apart, and one may fail without the other (quota full) or be of an older list (the list arrives before the state): without
 * the stamp, a shortcut that now holds another app would open offline with the logo of the previous one.
 */
export function tvIconsStamp(text: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index++) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return `${text.length}:${(hash >>> 0).toString(16)}`;
}

/** What is known of a TV at the moment it is kept or read back. */
export interface SeenTv {
  readonly state: TvState;
  readonly seenAt: number;
  readonly shortcuts: TvShortcut[] | null;
}

interface CachedTv extends SeenTv {
  /** The TV the state belongs to (`null` = the default one, also in what was kept before there were several). */
  readonly tv?: string | null;
  /** The stamp (`tvIconsStamp`) of the icons of this list; without it (or with another), the icons kept are not of this list. */
  readonly icons?: string | null;
}

/**
 * The last state seen of the TV and its app icons, kept in the browser to open the screen without network. Everything is of
 * one account and one TV (`tv`, `null` = the default one). A blocked or full storage never fails the caller.
 */
export class TvStateCache {
  /** The last text written in `ICONS_KEY`, not to write the same again. */
  private iconsSaved = '';
  /** The stamp of the icons of the list in use, which the state takes along (see `tvIconsStamp`). */
  private iconsStamp: string | null = null;

  constructor(private readonly doc: Document) {}

  /** The account changed: what is known of the icons written was of the previous one. */
  reset(): void {
    this.iconsSaved = '';
    this.iconsStamp = null;
  }

  /** The older keys, with no account, do not say whose data they hold: nothing reads them, they are only removed. */
  discardLegacy(): void {
    try {
      const storage = this.doc.defaultView?.localStorage;
      storage?.removeItem(CACHE_KEY);
      storage?.removeItem(ICONS_KEY);
    } catch {
      // storage blocked: nothing to remove and nothing to leak
    }
  }

  /** What was kept of this TV for this account, or `null` if there is nothing usable. */
  load(account: string, tv: string | null): SeenTv | null {
    try {
      const raw = this.doc.defaultView?.localStorage.getItem(tvStateCacheKey(account));
      if (!raw) return null;
      const cached = JSON.parse(raw) as Partial<CachedTv>;
      // The state kept is of a single TV: the one of another never counts as this one's.
      if ((cached.tv ?? null) !== tv) return null;
      const state = parseState(cached.state);
      if (!state || typeof cached.seenAt !== 'number') return null;
      return {
        // The link is of the moment it arrived: the one kept does not count again when the network is back.
        state: state.link ? { ...state, link: null } : state,
        seenAt: cached.seenAt,
        shortcuts: this.withIcons(account, parseShortcuts(cached.shortcuts), cached.icons),
      };
    } catch {
      // storage unavailable or corrupt text: starts with no known state
      return null;
    }
  }

  save(account: string, tv: string | null, seen: SeenTv): void {
    try {
      // Without the icons (see `ICONS_KEY`): the state always fits, whatever their size.
      const shortcuts = seen.shortcuts?.map((item) => ({ ...item, iconDataUri: null })) ?? null;
      const cached: CachedTv = {
        tv,
        state: seen.state,
        seenAt: seen.seenAt,
        shortcuts,
        icons: this.iconsStamp,
      };
      this.doc.defaultView?.localStorage.setItem(tvStateCacheKey(account), JSON.stringify(cached));
    } catch {
      // no storage: the state lives only in this screen
    }
  }

  /** Keeps the icons of the list (the first ones that fit the cap); does not write again if nothing changed. */
  saveIcons(account: string, list: readonly TvShortcut[]): void {
    const icons: Record<string, string> = {};
    let used = 0;
    for (const item of list) {
      const uri = item.iconDataUri;
      if (typeof uri !== 'string' || used + uri.length > ICONS_CACHE_MAX_CHARS) continue;
      icons[item.id] = uri;
      used += uri.length;
    }
    // Keys in a fixed order: a new order of the shortcuts must not rewrite (up to 1 MB) what did not change.
    const text = JSON.stringify(
      Object.fromEntries(Object.entries(icons).sort(([a], [b]) => (a < b ? -1 : 1))),
    );
    this.iconsStamp = tvIconsStamp(text);
    if (text === this.iconsSaved) return;
    try {
      this.doc.defaultView?.localStorage.setItem(tvIconsCacheKey(account), text);
      this.iconsSaved = text;
    } catch {
      // no storage or no room: no icons when opened offline (the initial shows; the stamp does not match), the rest goes on
    }
  }

  /** Gives the list kept its icons back (the offline screen shows the same tiles). */
  private withIcons(
    account: string,
    list: TvShortcut[] | null,
    stamp: unknown,
  ): TvShortcut[] | null {
    if (!list) return null;
    let icons: Record<string, unknown> = {};
    try {
      const raw = this.doc.defaultView?.localStorage.getItem(tvIconsCacheKey(account));
      // Icons of another list (or from before the stamp) do not say which app they are of: the screen opens with the initials.
      const parsed: unknown = raw && stamp === tvIconsStamp(raw) ? JSON.parse(raw) : null;
      // The list on screen is now the one kept: the state written again still takes the stamp of its icons.
      if (parsed) this.iconsStamp = stamp as string;
      if (parsed && typeof parsed === 'object') icons = parsed as Record<string, unknown>;
    } catch {
      // corrupt text: goes on without icons
    }
    return list.map((item) => {
      const icon = icons[item.id];
      return item.iconDataUri || typeof icon !== 'string' ? item : { ...item, iconDataUri: icon };
    });
  }
}
