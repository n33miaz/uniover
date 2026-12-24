import { TestBed } from '@angular/core/testing';
import { ShellUpdateBanner } from './shell-update-banner';
import { compareVersions, parseShellRelease, ShellUpdate } from './shell-update.service';

const AGENT = 'Mozilla/5.0 (Linux; Android 14; wv) Chrome/126.0.0.0 Mobile Safari/537.36';
const URL = 'https://example.com/app.apk';
const HOUR = 60 * 60 * 1000;

function release(latest: string, minimum = '0.0.0', url = URL) {
  return { android: { latest, minimum, url } };
}

function answer(body: unknown, status = 200) {
  return vi.fn().mockImplementation(async () => new Response(JSON.stringify(body), { status }));
}

function start(shell: string | null, fetchMock: ReturnType<typeof vi.fn>) {
  vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue(
    shell === null ? AGENT : `${AGENT} UniOverApp/${shell}`,
  );
  vi.stubGlobal('fetch', fetchMock);
  return TestBed.inject(ShellUpdate);
}

const settle = () => vi.advanceTimersByTimeAsync(0);

function foreground(state: DocumentVisibilityState = 'visible') {
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(state);
  document.dispatchEvent(new Event('visibilitychange'));
}

describe('ShellUpdate', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    sessionStorage.clear();
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('tells a shell below the minimum where the new one is', async () => {
    const fetchMock = answer(release('1.2.0', '1.1.0'));
    const update = start('1.0.9', fetchMock);
    await settle();

    expect(update.notice()).toEqual({ url: URL });
    expect(fetchMock).toHaveBeenCalledWith('/app-shell.json?fresh', { cache: 'no-store' });
  });

  it.each(['1.1.0', '1.1.9', '1.2.0', '2.0.0'])(
    'shows nothing to shell %s, which still works',
    async (version) => {
      const update = start(version, answer(release('1.2.0', '1.1.0')));
      await settle();

      expect(update.notice()).toBeNull();
    },
  );

  it('asks again on return to the foreground at most once per hour', async () => {
    const fetchMock = answer(release('1.2.0'));
    start('1.2.0', fetchMock);
    await settle();

    await vi.advanceTimersByTimeAsync(HOUR - 1);
    foreground();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1);
    foreground('hidden');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    foreground();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it.each<[string, ReturnType<typeof vi.fn>]>([
    ['network failure', vi.fn().mockRejectedValue(new TypeError('offline'))],
    ['error status', answer(release('9.0.0', '9.0.0'), 500)],
    ['not JSON', vi.fn().mockResolvedValue(new Response('<html>'))],
    ['malformed file', answer({ android: { latest: '9' } })],
  ])('shows nothing on %s', async (_name, fetchMock) => {
    const update = start('1.0.0', fetchMock);
    await settle();

    expect(update.notice()).toBeNull();
  });

  it('does nothing outside the app', async () => {
    const fetchMock = answer(release('9.0.0', '9.0.0'));
    const update = start(null, fetchMock);
    await settle();
    foreground();

    expect(update.notice()).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('ShellUpdateBanner', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  async function mount(shell: string, info: object = { version: 2 }) {
    vi.stubGlobal('Capacitor', { Plugins: { UniOverTv: { info: async () => info } } });
    const update = start(shell, answer(release('1.2.0', '1.1.0')));
    const fixture = TestBed.createComponent(ShellUpdateBanner);
    await vi.waitFor(() => expect(fetch).toHaveBeenCalled());
    await fixture.whenStable();
    return { update, fixture, el: fixture.nativeElement as HTMLElement };
  }

  it('is not on screen while the shell still works', async () => {
    const { el } = await mount('1.1.0');
    expect(el.querySelector('.banner')).toBeNull();
    expect(el.textContent?.trim()).toBe('');
  });

  it('gives the address to open in the browser to an app that does not download', async () => {
    const { update, fixture, el } = await mount('1.0.0');
    await vi.waitFor(() => expect(update.notice()).not.toBeNull());
    await fixture.whenStable();
    expect(el.textContent).toContain('Abra uniover.onrender.com/instalar no navegador do celular');
    expect(el.querySelector('a')).toBeNull();
  });

  it('offers only the download below the minimum', async () => {
    const { update, fixture, el } = await mount('1.0.0', { version: 2, build: 17_806_106 });
    await vi.waitFor(() => expect(update.notice()).not.toBeNull());
    await fixture.whenStable();
    expect(el.querySelector('a')?.getAttribute('href')).toBe(URL);
    expect(el.querySelectorAll('button').length).toBe(0);
  });
});

describe('compareVersions', () => {
  it.each<[string, string, number]>([
    ['1.2.3', '1.2.3', 0],
    ['1.2.3', '1.2.4', -1],
    ['1.10.0', '1.9.9', 1],
    ['2.0.0', '10.0.0', -1],
  ])('%s against %s', (a, b, sign) => {
    expect(Math.sign(compareVersions(a, b))).toBe(sign);
  });
});

describe('parseShellRelease', () => {
  it.each<[string, unknown]>([
    ['nothing', null],
    ['no android entry', {}],
    ['short version', release('1.2')],
    ['suffixed minimum', release('1.2.0', '1.0.0-rc')],
    ['insecure address', release('1.2.0', '0.0.0', 'http://example.com/app.apk')],
    ['script address', release('1.2.0', '0.0.0', 'javascript:alert(1)')],
  ])('rejects %s', (_name, body) => {
    expect(parseShellRelease(body)).toBeNull();
  });

  it('accepts the published file', async () => {
    const file = await import('../../../../../public/app-shell.json');
    expect(parseShellRelease(file.default)?.url).toBe(
      'https://uniover.onrender.com/instalar/uniover.apk',
    );
  });
});
