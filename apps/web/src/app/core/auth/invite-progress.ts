/** The tab where an invite has just become an account. The value is the module the link named, or nothing. */
const KEY = 'uniover.invite-ready';

/**
 * What a reload of the last step needs, and nothing else: that the account was created in this tab and the id of the module of
 * the link. The secret, the e-mail and the password never come here. Without storage the reload finds a link already used.
 */
export const inviteProgress = {
  save(win: Window | null, module: string | null): void {
    try {
      win?.sessionStorage.setItem(KEY, module ?? '');
    } catch {
      // Storage full or blocked: the step is valid until the page closes.
    }
  },
  /** The module of the invite (`''` without one), or `null` when no invite was accepted in this tab. */
  read(win: Window | null): string | null {
    try {
      return win?.sessionStorage.getItem(KEY) ?? null;
    } catch {
      return null;
    }
  },
  clear(win: Window | null): void {
    try {
      win?.sessionStorage.removeItem(KEY);
    } catch {
      // Storage blocked: there was nothing in it.
    }
  },
};
