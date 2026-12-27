import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { SessionState } from '../../../../core/session/session-state';
import { type FakeTvPlugin, createFakeTvPlugin, nativeError } from './fake-tv-plugin';
import { NativeCarrier } from './native-carrier';
import { PhoneTvs } from './phone-tvs';
import { type TvCommand, type TvCommandKind, TvNotSent } from './tv-carrier';

const ALL = ['key', 'text', 'launch', 'apps', 'settings', 'powerOff'];
const KEY: TvCommand = { kind: 'key', key: 'OK' };

describe('NativeCarrier', () => {
  let plugin: FakeTvPlugin;
  let carrier: NativeCarrier;

  /** The TV `n1` of this phone, linked to `account` or, with `null`, only of the phone. */
  const setUp = async (features = ALL, account: string | null = 'casa', family = 'android') => {
    plugin = createFakeTvPlugin(features);
    plugin.info.mockResolvedValue({
      version: 2,
      needsPermission: false,
      families: [{ id: family, features }],
    });
    plugin.has('n1', 'Sala', family);
    plugin.install();
    TestBed.inject(SessionState).setUser({
      id: '1',
      email: '1@example.com',
      displayName: '1',
      role: 'owner',
    });
    const phones = TestBed.inject(PhoneTvs);
    await phones.start();
    await phones.keep({ id: 'n1', family, name: 'Sala' }, account);
    carrier = TestBed.inject(NativeCarrier);
  };
  const rejection = (work: Promise<unknown>) =>
    work.then(
      () => null,
      (error: unknown) => error,
    );
  const answerOf = (error: unknown) => {
    expect(error).toBeInstanceOf(HttpErrorResponse);
    const { status, error: body } = error as HttpErrorResponse;
    return [status, body?.agentError];
  };

  beforeEach(() => localStorage.clear());
  afterEach(() => {
    plugin.remove();
    localStorage.clear();
  });

  describe('carries', () => {
    it('a TV of the account only while the phone reaches it', async () => {
      await setUp();
      expect(carrier.carries('key', 'casa')).toBe(false);
      plugin.state('n1');
      expect(carrier.carries('key', 'casa')).toBe(true);
      plugin.state('n1', { reachable: false });
      expect(carrier.carries('key', 'casa')).toBe(false);
    });

    it('a TV only of the phone even before the phone reaches it', async () => {
      await setUp(ALL, null);
      expect(carrier.carries('key', 'phone:n1')).toBe(true);
    });

    it('nothing for a TV this phone does not have', async () => {
      await setUp();
      plugin.state('n1');
      expect(carrier.carries('key', 'outra')).toBe(false);
      expect(carrier.carries('key', 'phone:n1')).toBe(false);
      expect(carrier.carries('key', null)).toBe(false);
    });

    it.each<[TvCommandKind, string]>([
      ['key', 'key'],
      ['text', 'text'],
      ['launch', 'launch'],
      ['settings', 'settings'],
      ['power-off', 'powerOff'],
    ])('"%s" only when the app says "%s"', async (kind, feature) => {
      await setUp(ALL.filter((other) => other !== feature));
      plugin.state('n1');
      expect(carrier.carries(kind, 'casa')).toBe(false);
      TestBed.resetTestingModule();
      localStorage.clear();
      await setUp([feature]);
      plugin.state('n1');
      expect(carrier.carries(kind, 'casa')).toBe(true);
    });
  });

  describe('a refused command', () => {
    it('for a TV that left the phone was not sent, and the app is not asked', async () => {
      await setUp();
      const error = await rejection(carrier.send(KEY, 'outra'));
      expect(error).toBeInstanceOf(TvNotSent);
      expect(answerOf((error as TvNotSent).failure)).toEqual([502, 'TV_UNREACHABLE']);
      expect(plugin.key).not.toHaveBeenCalled();
    });

    it.each([
      ['not_paired', 'TV_UNREACHABLE'],
      ['permission', 'TV_UNREACHABLE'],
      ['unsupported', 'unsupported'],
    ])('says it was not sent, and why: %s', async (code, agentError) => {
      await setUp();
      plugin.key.mockRejectedValue(nativeError(code));
      const error = await rejection(carrier.send(KEY, 'casa'));
      expect(error).toBeInstanceOf(TvNotSent);
      expect(answerOf((error as TvNotSent).failure)).toEqual([502, agentError]);
    });

    it.each([
      ['uncertain', 504, undefined],
      ['cancelled', 502, 'failed'],
      ['invalid', 502, 'unsupported'],
      ['something new', 502, 'failed'],
    ])('never says it was not sent after "%s"', async (code, status, agentError) => {
      await setUp();
      plugin.key.mockRejectedValue(nativeError(code));
      const error = await rejection(carrier.send(KEY, 'casa'));
      expect(error).not.toBeInstanceOf(TvNotSent);
      expect(answerOf(error)).toEqual([status, agentError]);
    });

    it.each([
      ['an error without a code', new Error('bridge gone')],
      ['a text', 'unreachable'],
      ['nothing', undefined],
    ])('is a plain failure when the app rejects with %s', async (_, reason) => {
      await setUp();
      plugin.key.mockRejectedValue(reason);
      expect(answerOf(await rejection(carrier.send(KEY, 'casa')))).toEqual([502, 'failed']);
    });

    it('is a plain failure when the app has no such method', async () => {
      await setUp();
      plugin.key.mockImplementation(() => {
        throw new TypeError('not a function');
      });
      expect(answerOf(await rejection(carrier.send(KEY, 'casa')))).toEqual([502, 'failed']);
    });

    it.each<[TvCommand, 'text' | 'launch' | 'openSettings' | 'powerOff']>([
      [{ kind: 'text', text: 'ola' }, 'text'],
      [{ kind: 'launch', id: 's1' }, 'launch'],
      [{ kind: 'settings', screen: 'WIFI' }, 'openSettings'],
      [{ kind: 'power-off', safe: true }, 'powerOff'],
    ])('is explained the same way for $kind', async (command, method) => {
      await setUp();
      plugin[method].mockRejectedValue(nativeError('no_network'));
      const error = await rejection(carrier.send(command, 'casa'));
      expect(error).toBeInstanceOf(TvNotSent);
      plugin[method].mockRejectedValue(nativeError('uncertain'));
      expect(answerOf(await rejection(carrier.send(command, 'casa')))).toEqual([504, undefined]);
      expect(plugin[method]).toHaveBeenCalledTimes(2);
    });
  });

  it('answers nothing for a command that is not a turning off', async () => {
    await setUp();
    expect(await carrier.send(KEY, 'casa')).toBeNull();
    expect(await carrier.send({ kind: 'text', text: '' }, 'casa')).toBeNull();
    expect(plugin.text).toHaveBeenCalledExactlyOnceWith({ id: 'n1', text: '' });
  });

  it.each([
    [{ outcome: 'off' }, 'off'],
    [{ outcome: 'already_off' }, 'already_off'],
    [{ outcome: 'something new' }, 'sent'],
    [{}, 'sent'],
    [undefined, 'sent'],
  ])('reads the turning off %j as "%s"', async (answer, outcome) => {
    await setUp();
    plugin.powerOff.mockResolvedValue(answer as never);
    expect(await carrier.send({ kind: 'power-off', safe: false }, 'casa')).toBe(outcome);
  });

  it('keeps the name of the app inside its link', async () => {
    await setUp(['launch']);
    await carrier.send({ kind: 'launch', id: 's1', package: 'com.example&id=other#x' }, 'casa');
    expect(plugin.launch).toHaveBeenCalledExactlyOnceWith({
      id: 'n1',
      link: 'market://launch?id=com.example%26id%3Dother%23x',
    });
  });

  describe('a known app', () => {
    const APPS = [
      ['com.google.android.youtube.tv', 'https://www.youtube.com'],
      ['com.amazon.amazonvideo.livingroom', 'https://app.primevideo.com'],
      ['com.disney.disneyplus', 'https://www.disneyplus.com'],
    ];

    it.each(APPS)('opens %s by its own link without the debugging port', async (app, link) => {
      await setUp(['launch']);
      await carrier.send({ kind: 'launch', id: 's1', package: app }, 'casa');
      expect(plugin.launch).toHaveBeenCalledExactlyOnceWith({ id: 'n1', link });
    });

    it.each(APPS)('opens %s by its own link after the port did not', async (app, link) => {
      await setUp(['launch']);
      plugin.state('n1', { adb: 'granted' });
      plugin.launch.mockRejectedValueOnce(nativeError('adb_unreachable'));
      await carrier.send({ kind: 'launch', id: 's1', package: app }, 'casa');
      expect(plugin.launch.mock.calls).toEqual([[{ id: 'n1', app }], [{ id: 'n1', link }]]);
    });

    it.each(['com.example.app', 'constructor'])('is not %s, which keeps the link', async (app) => {
      await setUp(['launch']);
      await carrier.send({ kind: 'launch', id: 's1', package: app }, 'casa');
      const link = `market://launch?id=${app}`;
      expect(plugin.launch).toHaveBeenCalledExactlyOnceWith({ id: 'n1', link });
    });

    it.each([
      [['launch', 'apps'], { id: 'n1', app: APPS[0][0] }],
      [['launch'], { id: 'n1', link: `market://launch?id=${APPS[0][0]}` }],
    ])('opens on a Samsung with %j as before', async (features, request) => {
      await setUp(features, 'casa', 'samsung');
      await carrier.send({ kind: 'launch', id: 's1', package: APPS[0][0] }, 'casa');
      expect(plugin.launch).toHaveBeenCalledExactlyOnceWith(request);
    });
  });

  describe('with the debugging port of the TV', () => {
    const LAUNCH: TvCommand = { kind: 'launch', id: 's1', package: 'com.example.app' };
    const LINK = { id: 'n1', link: 'market://launch?id=com.example.app' };
    const APP = { id: 'n1', app: 'com.example.app' };

    it('opens apps by link and leaves the settings to the PC until the TV accepts the phone', async () => {
      await setUp(['launch']);
      plugin.state('n1', { adb: 'missing' });
      expect(carrier.carries('settings', 'casa')).toBe(false);
      await carrier.send(LAUNCH, 'casa');
      expect(plugin.launch).toHaveBeenCalledExactlyOnceWith(LINK);
    });

    it('opens apps by their package and the settings after it', async () => {
      await setUp(['launch']);
      plugin.state('n1', { adb: 'granted' });
      expect(carrier.carries('settings', 'casa')).toBe(true);
      await carrier.send(LAUNCH, 'casa');
      expect(plugin.launch).toHaveBeenCalledExactlyOnceWith(APP);
    });

    it.each(['adb_unauthorized', 'adb_unreachable', 'invalid'])(
      'opens by link when the port answers "%s"',
      async (code) => {
        await setUp(['launch']);
        plugin.state('n1', { adb: 'granted' });
        plugin.launch.mockRejectedValueOnce(nativeError(code));
        await carrier.send(LAUNCH, 'casa');
        expect(plugin.launch.mock.calls).toEqual([[APP], [LINK]]);
      },
    );

    it.each(['uncertain', 'failed'])('does not open twice after "%s"', async (code) => {
      await setUp(['launch']);
      plugin.state('n1', { adb: 'granted' });
      plugin.launch.mockRejectedValueOnce(nativeError(code));
      expect(await rejection(carrier.send(LAUNCH, 'casa'))).toBeInstanceOf(HttpErrorResponse);
      expect(plugin.launch).toHaveBeenCalledTimes(1);
    });
  });
});
