/**
 * Where this device keeps, per account, the TVs paired on the phone and the end of each shared one. The TV screen writes
 * them; whoever reads them does it here, so the keys and what counts as a valid entry are said once.
 */
const LINKS_KEY = 'uniover.tv.phone';

/** Native id → TV of the account, or `null` for a TV only of this phone. */
export type PhoneTvLinks = Readonly<Record<string, string | null>>;

/** TV of the account → the instant it ends, in milliseconds. */
export type PhoneTvEnds = Readonly<Record<string, number>>;

/** Where the TVs this account paired on this device are, each one with the TV of the account it is. */
export function phoneTvsStorageKey(accountId: string): string {
  return `${LINKS_KEY}.${encodeURIComponent(accountId)}`;
}

/** Where the end of each TV that a family shares with this account is, for a page that opens with no server. */
export function phoneTvEndsStorageKey(accountId: string): string {
  return `${LINKS_KEY}.until.${encodeURIComponent(accountId)}`;
}

export function readPhoneTvLinks(win: Window | null, accountId: string): PhoneTvLinks {
  return readEntries(
    win,
    phoneTvsStorageKey(accountId),
    (tvId): tvId is string | null => tvId === null || typeof tvId === 'string',
  );
}

export function readPhoneTvEnds(win: Window | null, accountId: string): PhoneTvEnds {
  return readEntries(
    win,
    phoneTvEndsStorageKey(accountId),
    (end): end is number => typeof end === 'number',
  );
}

/** The valid entries of the object kept under `key`; none without storage or with something else there. */
function readEntries<T>(
  win: Window | null,
  key: string,
  valid: (value: unknown) => value is T,
): Record<string, T> {
  try {
    const stored: unknown = JSON.parse(win?.localStorage.getItem(key) ?? 'null');
    if (!stored || typeof stored !== 'object') return {};
    return Object.fromEntries(
      Object.entries(stored).filter((entry): entry is [string, T] => valid(entry[1])),
    );
  } catch {
    return {};
  }
}
