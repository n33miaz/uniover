import type { UniOverPhonePlugin } from './native-plugins';
import { completePhoneFunctions } from './phone-functions';

/** The part of the WebView this file looks at, with only the functions a test gives it. */
interface FakeNavigator {
  userActivation?: { isActive: boolean };
  share?: (data?: ShareData) => Promise<void>;
  canShare?: (data?: ShareData) => boolean;
  wakeLock?: { request(type?: string): Promise<WakeLockSentinel> };
  clipboard?: { readText?: () => Promise<string>; writeText?: () => Promise<void> };
}

class FakeDocument extends EventTarget {
  readonly baseURI = 'https://example.test/tv/';
  visibilityState: DocumentVisibilityState = 'visible';

  show(state: DocumentVisibilityState): void {
    this.visibilityState = state;
    this.dispatchEvent(new Event('visibilitychange'));
  }
}

function setUp(nav: FakeNavigator = {}, withPlugin = true) {
  const plugin = {
    share: vi.fn<UniOverPhonePlugin['share']>().mockResolvedValue(undefined),
    keepScreenOn: vi.fn<UniOverPhonePlugin['keepScreenOn']>().mockResolvedValue(undefined),
    readText: vi.fn<UniOverPhonePlugin['readText']>().mockResolvedValue({ value: 'copied' }),
  };
  const doc = new FakeDocument();
  const win = {
    navigator: nav,
    document: doc,
    Capacitor: { Plugins: withPlugin ? { UniOverPhone: plugin } : {} },
  } as unknown as Window;
  completePhoneFunctions(win);
  return { plugin, doc, nav };
}

const refusal = () => new DOMException('refused', 'NotAllowedError');
const nameOf = (promise: Promise<unknown>) =>
  promise.then(
    () => 'resolved',
    (error: Error) => error.name,
  );

describe('completePhoneFunctions', () => {
  it('changes nothing without a window, in a browser or in an app without the plugin', () => {
    expect(() => completePhoneFunctions(null)).not.toThrow();
    const readText = () => Promise.resolve('');
    const { nav } = setUp({ clipboard: { readText } }, false);
    expect(Object.keys(nav)).toEqual(['clipboard']);
    expect(nav.clipboard?.readText).toBe(readText);
  });

  it('answers the back gesture of the app, with or without the plugin', () => {
    const win = {
      navigator: { userAgent: 'Chrome/140.0.0.0 UniOverApp/1.2.3' },
      document: document.implementation.createHTMLDocument(),
    };
    completePhoneFunctions(win as unknown as Window);
    expect(win).toHaveProperty('uniOverCloseDialog');
  });

  describe('share', () => {
    it('keeps the functions the WebView has', () => {
      const share = () => Promise.resolve();
      const canShare = () => true;
      const { nav } = setUp({ share, canShare });
      expect(nav.share).toBe(share);
      expect(nav.canShare).toBe(canShare);
    });

    it('hands the title, the text and the absolute link to the app', async () => {
      const { nav, plugin } = setUp();
      await nav.share!({ title: 'Title', text: 'Text', url: '/shopping/1' });
      expect(plugin.share).toHaveBeenCalledWith({
        title: 'Title',
        text: 'Text',
        url: 'https://example.test/shopping/1',
        files: [],
      });
    });

    it('hands the files over in base 64, with the type alone', async () => {
      const { nav, plugin } = setUp();
      const file = new File(['ab'], 'week.csv', { type: 'text/csv;charset=utf-8' });
      expect(nav.canShare!({ files: [file] })).toBe(true);
      await nav.share!({ files: [file] });
      expect(plugin.share).toHaveBeenCalledWith({
        files: [{ name: 'week.csv', mimeType: 'text/csv', base64: 'YWI=' }],
      });
    });

    it.each<[string, ShareData | undefined]>([
      ['nothing', undefined],
      ['empty data', {}],
      ['no file', { files: [] }],
      ['a script address', { url: 'javascript:void 0' }],
      ['a broken address', { url: 'https://' }],
      ['a long text', { text: 'a'.repeat(100_001) }],
      ['another type', { files: [new File(['a'], 'a.html', { type: 'text/html' })] }],
      ['a file without type', { files: [new File(['a'], 'a')] }],
      [
        'too many files',
        { files: Array.from({ length: 11 }, () => new File([], 'a.png', { type: 'image/png' })) },
      ],
    ])('cannot share %s', async (_name, data) => {
      const { nav, plugin } = setUp();
      expect(nav.canShare!(data)).toBe(false);
      expect(await nameOf(nav.share!(data))).toBe('TypeError');
      expect(plugin.share).not.toHaveBeenCalled();
    });

    it('adds up the size of the files', () => {
      const { nav } = setUp();
      const file = new File([], 'a.png', { type: 'image/png' });
      Object.defineProperty(file, 'size', { value: 11 * 1024 * 1024 });
      expect(nav.canShare!({ files: [file] })).toBe(true);
      expect(nav.canShare!({ files: [file, file] })).toBe(false);
    });

    it('needs a recent tap, as in a browser', async () => {
      const { nav, plugin } = setUp({ userActivation: { isActive: false } });
      expect(await nameOf(nav.share!({ text: 'Text' }))).toBe('NotAllowedError');
      expect(plugin.share).not.toHaveBeenCalled();
    });

    it.each([
      ['cancelled', 'AbortError'],
      ['busy', 'InvalidStateError'],
      ['invalid', 'TypeError'],
      ['too_large', 'TypeError'],
      ['unavailable', 'DataError'],
    ])('tells the refusal %s as %s', async (code, name) => {
      const { nav, plugin } = setUp();
      plugin.share.mockRejectedValue(Object.assign(new Error(code), { code }));
      expect(await nameOf(nav.share!({ text: 'Text' }))).toBe(name);
    });
  });

  describe('wakeLock', () => {
    it('keeps the screen on until the last lock is released', async () => {
      const { nav, plugin } = setUp();
      const first = await nav.wakeLock!.request('screen');
      const second = await nav.wakeLock!.request();
      expect(first.type).toBe('screen');
      const released = vi.fn();
      first.addEventListener('release', released);

      await first.release();
      await first.release();
      expect(first.released).toBe(true);
      expect(released).toHaveBeenCalledTimes(1);
      expect(second.released).toBe(false);
      expect(plugin.keepScreenOn).not.toHaveBeenCalledWith({ enabled: false });

      await second.release();
      expect(plugin.keepScreenOn).toHaveBeenLastCalledWith({ enabled: false });
    });

    it('releases when the page is hidden, and gives no lock to a hidden page', async () => {
      const { nav, plugin, doc } = setUp();
      const lock = await nav.wakeLock!.request('screen');
      const released = vi.fn();
      lock.onrelease = released;
      doc.show('hidden');
      expect(lock.released).toBe(true);
      expect(released).toHaveBeenCalledTimes(1);
      expect(plugin.keepScreenOn).toHaveBeenLastCalledWith({ enabled: false });

      expect(await nameOf(nav.wakeLock!.request('screen'))).toBe('NotAllowedError');
      doc.show('visible');
      expect((await nav.wakeLock!.request('screen')).released).toBe(false);
    });

    it('gives no lock when the page hides before the app answers', async () => {
      const { nav, plugin, doc } = setUp();
      let answer: () => void = () => undefined;
      plugin.keepScreenOn.mockReturnValueOnce(new Promise<void>((resolve) => (answer = resolve)));
      const request = nameOf(nav.wakeLock!.request('screen'));
      doc.show('hidden');
      answer();
      expect(await request).toBe('NotAllowedError');
      expect(plugin.keepScreenOn).toHaveBeenLastCalledWith({ enabled: false });
    });

    it('refuses another type and tells when the app refuses', async () => {
      const { nav, plugin } = setUp();
      expect(await nameOf(nav.wakeLock!.request('system'))).toBe('TypeError');
      plugin.keepScreenOn.mockRejectedValueOnce(new Error('unavailable'));
      expect(await nameOf(nav.wakeLock!.request('screen'))).toBe('NotAllowedError');
    });

    it('uses the lock of the WebView when it gives one', async () => {
      const lock = {} as WakeLockSentinel;
      const { nav, plugin } = setUp({ wakeLock: { request: () => Promise.resolve(lock) } });
      expect(await nav.wakeLock!.request('screen')).toBe(lock);
      expect(plugin.keepScreenOn).not.toHaveBeenCalled();
    });

    it('asks the app when the WebView has the function and always refuses it', async () => {
      const { nav, plugin } = setUp({ wakeLock: { request: () => Promise.reject(refusal()) } });
      expect((await nav.wakeLock!.request('screen')).released).toBe(false);
      expect(plugin.keepScreenOn).toHaveBeenCalledWith({ enabled: true });
    });
  });

  describe('clipboard.readText', () => {
    it('reads by the app where the WebView has no function, and leaves writing alone', async () => {
      const writeText = () => Promise.resolve();
      const { nav } = setUp({ clipboard: { writeText } });
      expect(await nav.clipboard!.readText!()).toBe('copied');
      expect(nav.clipboard!.writeText).toBe(writeText);
      expect(await setUp().nav.clipboard!.readText!()).toBe('copied');
    });

    it('uses the text of the WebView when it gives one', async () => {
      const { nav, plugin } = setUp({ clipboard: { readText: () => Promise.resolve('own') } });
      expect(await nav.clipboard!.readText!()).toBe('own');
      expect(plugin.readText).not.toHaveBeenCalled();
    });

    it('asks the app when the WebView refuses, and only then', async () => {
      const refused = setUp({ clipboard: { readText: () => Promise.reject(refusal()) } });
      expect(await refused.nav.clipboard!.readText!()).toBe('copied');

      const broken = setUp({ clipboard: { readText: () => Promise.reject(new TypeError()) } });
      expect(await nameOf(broken.nav.clipboard!.readText!())).toBe('TypeError');
      expect(broken.plugin.readText).not.toHaveBeenCalled();
    });

    it('rejects as the standard when the app refuses', async () => {
      const { nav, plugin } = setUp();
      plugin.readText.mockRejectedValue(Object.assign(new Error('no_tap'), { code: 'no_tap' }));
      expect(await nameOf(nav.clipboard!.readText!())).toBe('NotAllowedError');
    });
  });
});
