import { answerBackGesture } from './back-gesture';
import { type UniOverPhoneFile, type UniOverPhonePlugin, readUniOverPhone } from './native-plugins';

// The app has the same limits, in ShareRequest.java; apps/mobile/tests/phone-rules.test.mjs compares them.
const MAX_TITLE = 1_000;
const MAX_TEXT = 100_000;
const MAX_URL = 4_096;
const MAX_FILES = 10;
const MAX_BYTES = 20 * 1024 * 1024;
const TYPES = [
  'application/json',
  'image/jpeg',
  'image/png',
  'image/webp',
  'text/csv',
  'text/plain',
];

/** What a page shares, already checked and with an absolute link. */
interface Shareable {
  readonly title?: string;
  readonly text?: string;
  readonly url?: string;
  readonly files: readonly File[];
}

/**
 * Completes, inside the Android app, the standard functions that a phone browser has and the WebView does not do, so the
 * screens keep one code: `navigator.share`, `canShare`, `wakeLock` and `clipboard.readText`. What the WebView does stays
 * its own; a function that it has and refuses goes to the app. A browser and an app without the plugin stay as they are.
 * The back gesture is answered from here too, with no plugin.
 */
export function completePhoneFunctions(win: Window | null): void {
  if (win) answerBackGesture(win);
  const plugin = win && readUniOverPhone(win);
  if (!plugin) return;
  const nav = win.navigator;
  if (typeof nav.share !== 'function') {
    define(nav, 'share', (data?: ShareData) => share(win, plugin, data));
    define(nav, 'canShare', (data?: ShareData) => shareable(win, data) !== null);
  }

  const locks = new ScreenLocks(win.document, plugin);
  const lock = (type: WakeLockType = 'screen') => locks.request(type);
  if (typeof nav.wakeLock?.request === 'function') {
    orApp<'request', [WakeLockType?], WakeLockSentinel>(nav.wakeLock, 'request', lock);
  } else {
    define(nav, 'wakeLock', { request: lock });
  }

  const readText = () => readClipboard(plugin);
  if (typeof nav.clipboard?.readText === 'function') {
    orApp<'readText', [], string>(nav.clipboard, 'readText', readText);
  } else if (nav.clipboard) {
    define(nav.clipboard, 'readText', readText);
  } else {
    define(nav, 'clipboard', { readText });
  }
}

function define(target: object, name: string, value: unknown): void {
  Object.defineProperty(target, name, { configurable: true, value });
}

/** The function of the WebView first, and the one of the app when the WebView does not allow it. */
function orApp<K extends string, A extends unknown[], R>(
  target: Record<K, (...args: A) => Promise<R>>,
  name: K,
  app: (...args: A) => Promise<R>,
): void {
  const own: (...args: A) => Promise<R> = target[name];
  define(target, name, async (...args: A) => {
    try {
      return await own.apply(target, args);
    } catch (error) {
      if ((error as { name?: string } | null)?.name !== 'NotAllowedError') throw error;
      return app(...args);
    }
  });
}

// --- share ----------------------------------------------------------------------------------------

async function share(win: Window, plugin: UniOverPhonePlugin, data?: ShareData): Promise<void> {
  const checked = shareable(win, data);
  if (!checked) throw new TypeError('This data cannot be shared.');
  if (win.navigator.userActivation?.isActive === false) {
    throw new DOMException('Sharing needs a tap.', 'NotAllowedError');
  }
  const files = await Promise.all(checked.files.map(toAppFile));
  try {
    await plugin.share({ ...checked, files });
  } catch (error) {
    throw shareError(codeOf(error));
  }
}

/** `null` when it cannot be shared: nothing in it, an address that is not of the web, or files outside the limits. */
function shareable(win: Window, data?: ShareData): Shareable | null {
  const { title, text, url, files = [] } = data ?? {};
  if (title === undefined && text === undefined && url === undefined && !files.length) return null;
  if ((title?.length ?? 0) > MAX_TITLE || (text?.length ?? 0) > MAX_TEXT) return null;
  if (!title && !text && url === undefined && !files.length) return null;
  const checked = {
    ...(title === undefined ? {} : { title }),
    ...(text === undefined ? {} : { text }),
    files,
  };
  if (files.length > MAX_FILES || !files.every((file) => TYPES.includes(typeOf(file)))) return null;
  if (files.reduce((total, file) => total + file.size, 0) > MAX_BYTES) return null;
  if (url === undefined) return checked;
  const address = parseUrl(url, win.document.baseURI);
  if (!address || !/^https?:$/.test(address.protocol) || address.href.length > MAX_URL) return null;
  return { ...checked, url: address.href };
}

/** `URL.parse` is newer than the oldest WebView the app accepts. */
function parseUrl(url: string, base: string): URL | null {
  try {
    return new URL(url, base);
  } catch {
    return null;
  }
}

function typeOf(file: File): string {
  return file.type.split(';', 1)[0].trim().toLowerCase();
}

async function toAppFile(file: File): Promise<UniOverPhoneFile> {
  const base64 = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve((reader.result as string).split(',', 2)[1] ?? '');
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
  return { name: file.name, mimeType: typeOf(file), base64 };
}

function shareError(code: string | undefined): Error {
  switch (code) {
    case 'cancelled':
      return new DOMException('The share was cancelled.', 'AbortError');
    case 'busy':
      return new DOMException('A share is already open.', 'InvalidStateError');
    case 'invalid':
    case 'too_large':
      return new TypeError('This data cannot be shared.');
    default:
      return new DOMException('The app could not share.', 'DataError');
  }
}

function codeOf(error: unknown): string | undefined {
  return (error as { code?: string } | null)?.code;
}

// --- screen ---------------------------------------------------------------------------------------

/** One lock of a page. The screen may turn off again after the last one. */
class ScreenLock extends EventTarget implements WakeLockSentinel {
  readonly type = 'screen';
  released = false;
  onrelease: ((this: WakeLockSentinel, event: Event) => unknown) | null = null;

  constructor(private readonly letGo: (lock: ScreenLock) => void) {
    super();
  }

  release(): Promise<void> {
    if (!this.released) {
      this.released = true;
      this.letGo(this);
      const event = new Event('release');
      this.onrelease?.(event);
      this.dispatchEvent(event);
    }
    return Promise.resolve();
  }
}

class ScreenLocks {
  private readonly held = new Set<ScreenLock>();

  constructor(
    private readonly doc: Document,
    private readonly plugin: UniOverPhonePlugin,
  ) {
    // As in a browser: a hidden page keeps no lock, and asks again when it comes back.
    doc.addEventListener('visibilitychange', () => {
      if (doc.visibilityState === 'hidden') for (const lock of [...this.held]) void lock.release();
    });
  }

  async request(type: WakeLockType): Promise<WakeLockSentinel> {
    if (type !== 'screen') throw new TypeError(`Unknown lock: ${String(type)}`);
    if (this.doc.visibilityState === 'hidden') throw notAllowed();
    const lock = new ScreenLock(() => {
      this.held.delete(lock);
      if (!this.held.size) void this.plugin.keepScreenOn({ enabled: false }).catch(() => undefined);
    });
    // Counted before the answer, so that hiding the page, or releasing another lock, sees this one too.
    this.held.add(lock);
    try {
      await this.plugin.keepScreenOn({ enabled: true });
    } catch {
      void lock.release();
    }
    if (lock.released) throw notAllowed();
    return lock;
  }
}

function notAllowed(): DOMException {
  return new DOMException('The screen lock was refused.', 'NotAllowedError');
}

// --- clipboard ------------------------------------------------------------------------------------

async function readClipboard(plugin: UniOverPhonePlugin): Promise<string> {
  try {
    return (await plugin.readText()).value;
  } catch {
    throw new DOMException('The clipboard was not read.', 'NotAllowedError');
  }
}
