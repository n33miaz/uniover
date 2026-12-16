/**
 * Is the open page older than the one the server delivers now? The new worker only takes over after downloading the whole
 * precache, so an app reopened after a deploy would keep showing the old screens meanwhile. The page itself is one small
 * request: when none of the open page's module scripts changed, the server's HTML still names all of them.
 */

/** Not in the precache (which holds `/`), so the worker never answers it: it always comes from the server. */
export const FRESH_PAGE_URL = '/index.html';

/** A `<script type="module" src>` in the HTML: without one the answer is not an app page and says nothing. */
const MODULE_SCRIPT = /<script\b[^>]*\btype="module"/i;

/**
 * `true` only when the server answered in time with an app page that no longer names some of `scripts` (file paths with the
 * build hash). No network, an error, an answer later than `timeoutMs` or anything else is `false`: never reload on a guess.
 */
export async function serverHasNewerPage(
  win: Window,
  scripts: readonly string[],
  timeoutMs: number,
): Promise<boolean> {
  if (scripts.length === 0 || typeof win.fetch !== 'function') return false;
  const abort = new AbortController();
  const timer = win.setTimeout(() => abort.abort(), timeoutMs);
  try {
    const response = await win.fetch(FRESH_PAGE_URL, { cache: 'no-cache', signal: abort.signal });
    if (!response.ok) return false;
    const html = await response.text();
    if (!MODULE_SCRIPT.test(html)) return false;
    return scripts.some((path) => !html.includes(path.slice(path.lastIndexOf('/') + 1)));
  } catch {
    return false;
  } finally {
    win.clearTimeout(timer);
  }
}
