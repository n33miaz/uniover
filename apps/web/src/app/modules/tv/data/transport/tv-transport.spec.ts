import { HttpErrorResponse, provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { SessionState } from '../../../../core/session/session-state';
import { makeTv } from '../../tv-test-kit';
import { TvSelection } from '../tv-selection';
import { FakeTvPlugin, createFakeTvPlugin, nativeError } from './fake-tv-plugin';
import { PhoneTvs } from './phone-tvs';
import { TvTransport } from './tv-transport';

const KEYS = '/api/v1/tv/keys?tvId=casa';

describe('TvTransport', () => {
  let plugin: FakeTvPlugin;
  let http: HttpTestingController;
  let transport: TvTransport;
  let phones: PhoneTvs;

  const settle = async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve();
  };
  /** The TV `casa` of the account, also paired on this phone (or only on the phone, without `account`). */
  const setUp = async ({
    reachable = true,
    account = 'casa' as string | null,
    features,
  }: {
    reachable?: boolean;
    account?: string | null;
    features?: string[];
  } = {}) => {
    plugin = createFakeTvPlugin(features);
    plugin.has('n1');
    plugin.install();
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    TestBed.inject(SessionState).setUser({
      id: '1',
      email: '1@example.com',
      displayName: '1',
      role: 'owner',
    });
    http = TestBed.inject(HttpTestingController);
    phones = TestBed.inject(PhoneTvs);
    await phones.start();
    await phones.keep({ id: 'n1', family: 'android', name: 'Sala' }, account);
    TestBed.inject(TvSelection).setTvs(account ? [makeTv('casa')] : phones.deviceTvs());
    transport = TestBed.inject(TvTransport);
    if (reachable) plugin.state('n1');
  };
  const failure = (work: Promise<unknown>) =>
    work.then(
      () => null,
      (error: HttpErrorResponse) => [error.status, error.error?.agentError],
    );

  beforeEach(() => localStorage.clear());
  afterEach(() => {
    http.verify();
    plugin.remove();
    localStorage.clear();
  });

  it('sends the key by the phone only, when both could carry it', async () => {
    await setUp();
    await transport.send({ kind: 'key', key: 'OK' });
    expect(plugin.key).toHaveBeenCalledExactlyOnceWith({ id: 'n1', key: 'OK' });
    http.expectNone(KEYS);
  });

  it('sends the key by the agent only, when the phone does not reach the TV', async () => {
    await setUp({ reachable: false });
    const sent = transport.send({ kind: 'key', key: 'OK' });
    http.expectOne(KEYS).flush(null);
    await sent;
    expect(plugin.key).not.toHaveBeenCalled();
  });

  it.each(['unreachable', 'no_network', 'not_paired', 'permission', 'unsupported', 'unknown_tv'])(
    'moves to the agent when the phone sent nothing: %s',
    async (code) => {
      await setUp();
      plugin.key.mockRejectedValue(nativeError(code));
      const sent = transport.send({ kind: 'key', key: 'OK' });
      await settle();
      http.expectOne(KEYS).flush(null);
      await sent;
    },
  );

  it.each([true, false])(
    'tells that the TV did not answer, and not that its PC is off (phone reaching it: %s)',
    async (reachable) => {
      await setUp({ reachable });
      plugin.key.mockRejectedValue(nativeError('unreachable'));
      const sent = failure(transport.send({ kind: 'key', key: 'OK' }));
      await settle();
      http.expectOne(KEYS).flush(null, { status: 503, statusText: 'off' });
      expect(await sent).toEqual([502, 'TV_UNREACHABLE']);
    },
  );

  it('keeps the word of the PC on what only the PC does', async () => {
    await setUp();
    const sent = failure(transport.send({ kind: 'settings', screen: 'WIFI' }));
    http
      .expectOne((request) => request.url.includes('/settings'))
      .flush(null, {
        status: 503,
        statusText: 'off',
      });
    expect(await sent).toEqual([503, undefined]);
  });

  it.each([
    ['uncertain', 504, undefined],
    ['expired', 502, 'expired'],
    ['hidden', 502, 'expired'],
    ['busy', 429, undefined],
    ['rate_limited', 429, undefined],
    ['text_changed', 502, 'text_field_closed'],
    ['something new', 502, 'failed'],
  ])('never repeats a command the phone answered with "%s"', async (code, status, agentError) => {
    await setUp();
    plugin.key.mockRejectedValue(nativeError(code));
    expect(await failure(transport.send({ kind: 'key', key: 'OK' }))).toEqual([status, agentError]);
    expect(plugin.key).toHaveBeenCalledTimes(1);
  });

  it('keeps the TV of the tap when the person changes TV while the phone tries', async () => {
    await setUp();
    TestBed.inject(TvSelection).setTvs([makeTv('casa'), makeTv('outra')]);
    let fail!: (error: Error) => void;
    plugin.key.mockReturnValue(new Promise((_, reject) => (fail = reject)));
    const sent = transport.send({ kind: 'key', key: 'OK' });
    TestBed.inject(TvSelection).select('outra');
    fail(nativeError('unreachable'));
    await settle();
    http.expectOne(KEYS).flush(null);
    await sent;
  });

  it('a TV only of the phone never goes to the server', async () => {
    await setUp({ account: null, reachable: false });
    plugin.key.mockRejectedValue(nativeError('unreachable'));
    expect(await failure(transport.send({ kind: 'key', key: 'OK' }))).toEqual([
      502,
      'TV_UNREACHABLE',
    ]);
    expect(await failure(transport.send({ kind: 'settings', screen: 'WIFI' }))).toEqual([
      502,
      'unsupported',
    ]);
  });

  it('opens an app by its link, or by the id when the TV has a list of its own', async () => {
    const shortcut = { id: 's1', package: 'com.example.app' };
    await setUp();
    await transport.send({ kind: 'launch', ...shortcut });
    expect(plugin.launch).toHaveBeenLastCalledWith({
      id: 'n1',
      link: 'market://launch?id=com.example.app',
    });
    TestBed.resetTestingModule();
    await setUp({ features: ['key', 'launch', 'apps', 'settings'] });
    await transport.send({ kind: 'launch', ...shortcut });
    expect(plugin.launch).toHaveBeenLastCalledWith({ id: 'n1', app: 'com.example.app' });
    await transport.send({ kind: 'settings', screen: 'WIFI' });
    expect(plugin.openSettings).toHaveBeenCalledWith({ id: 'n1', screen: 'WIFI' });
  });

  it('turns the TV off by one way, and says what happened', async () => {
    await setUp();
    expect(await transport.send({ kind: 'power-off', safe: true })).toBe('off');
    plugin.powerOff.mockRejectedValue(nativeError('uncertain'));
    expect(await failure(transport.send({ kind: 'power-off', safe: true }))).toEqual([
      504,
      undefined,
    ]);
    expect(plugin.powerOff).toHaveBeenCalledTimes(2);
  });

  it('sends the text by the phone', async () => {
    await setUp();
    await transport.send({ kind: 'text', text: 'ola' });
    expect(plugin.text).toHaveBeenCalledWith({ id: 'n1', text: 'ola' });
    expect(transport.carriesByPhone('text')).toBe(true);
    expect(transport.carriesByPhone('settings')).toBe(false);
  });
});
