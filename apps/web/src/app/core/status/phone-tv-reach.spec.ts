import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { SessionState } from '../session/session-state';
import { PhoneTvReach } from './phone-tv-reach';

const ACCOUNT = 'user@one/1';
const LINKS = `uniover.tv.phone.${encodeURIComponent(ACCOUNT)}`;
const ENDS = `uniover.tv.phone.until.${encodeURIComponent(ACCOUNT)}`;
const NOW = Date.UTC(2026, 0, 15, 12);

type TvState = (event: { id: string; reachable: boolean }) => void;

function nativeApp(tvs: readonly { id: string; reachable: boolean }[] = []) {
  const listeners: TvState[] = [];
  const plugin = {
    info: vi.fn(),
    list: vi.fn(async () => ({ tvs })),
    addListener: vi.fn((_event: string, listener: TvState) => {
      listeners.push(listener);
    }),
  };
  vi.stubGlobal('Capacitor', { Plugins: { UniOverTv: plugin } });
  return {
    plugin,
    emit: (id: string, reachable: boolean) =>
      listeners.forEach((listener) => listener({ id, reachable })),
  };
}

function store(key: string, value: unknown): void {
  localStorage.setItem(key, JSON.stringify(value));
}

function reach(account: string | null = ACCOUNT) {
  const accountId = signal(account);
  TestBed.configureTestingModule({
    providers: [{ provide: SessionState, useValue: { accountId } }],
  });
  return { service: TestBed.inject(PhoneTvReach), accountId };
}

describe('PhoneTvReach', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.useFakeTimers({ now: NOW });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it('lists nothing without an account, and follows the account when it arrives', () => {
    nativeApp();
    store(LINKS, { native: 'tv' });
    const { service, accountId } = reach(null);

    expect(service.tvs()).toEqual([]);
    accountId.set(ACCOUNT);
    expect(service.tvs()).toEqual([{ tvId: 'tv', answers: null }]);
  });

  it('lists nothing and asks nothing outside the app', async () => {
    vi.stubGlobal('Capacitor', { Plugins: {} });
    store(LINKS, { native: 'tv' });
    const { service } = reach();

    await expect(service.read()).resolves.toBeUndefined();
    expect(service.tvs()).toEqual([]);
  });

  it('lists the TVs of this account only', () => {
    nativeApp();
    store(LINKS, { own: 'mine', unnamed: null });
    store('uniover.tv.phone.other', { foreign: 'theirs' });
    const { service } = reach();

    expect(service.tvs()).toEqual([
      { tvId: 'mine', answers: null },
      { tvId: null, answers: null },
    ]);
  });

  it('leaves out a shared TV from the moment it ends', () => {
    nativeApp();
    store(LINKS, { a: 'past', b: 'ending', c: 'later', d: 'own' });
    store(ENDS, { past: NOW - 1, ending: NOW, later: NOW + 1 });
    const { service } = reach();

    expect(service.tvs().map((tv) => tv.tvId)).toEqual(['later', 'own']);
  });

  it('skips a TV id that is neither text nor null', () => {
    nativeApp();
    store(LINKS, { a: 7, b: { id: 'x' }, c: false, d: 'good', e: null });
    const { service } = reach();

    expect(service.tvs().map((tv) => tv.tvId)).toEqual(['good', null]);
  });

  it.each(['{broken', '"text"', 'null'])('lists nothing when the stored TVs are %s', (raw) => {
    nativeApp();
    localStorage.setItem(LINKS, raw);
    const { service } = reach();

    expect(service.tvs()).toEqual([]);
  });

  it('keeps the TVs when the stored ends are malformed', () => {
    nativeApp();
    store(LINKS, { native: 'tv' });
    localStorage.setItem(ENDS, '{broken');
    const { service } = reach();

    expect(service.tvs()).toEqual([{ tvId: 'tv', answers: null }]);
  });

  it('marks as answering only the TVs the app is connected to', async () => {
    nativeApp([
      { id: 'on', reachable: true },
      { id: 'off', reachable: false },
    ]);
    store(LINKS, { on: 'tv-on', off: 'tv-off', unlisted: 'tv-unlisted' });
    const { service } = reach();
    service.tvs();

    await service.read();

    expect(service.tvs()).toEqual([
      { tvId: 'tv-on', answers: true },
      { tvId: 'tv-off', answers: null },
      { tvId: 'tv-unlisted', answers: null },
    ]);
  });

  it('listens once however many times it reads', async () => {
    const app = nativeApp();
    const { service } = reach();

    await Promise.all([service.read(), service.read()]);
    await service.read();

    expect(app.plugin.addListener).toHaveBeenCalledTimes(1);
    expect(app.plugin.addListener).toHaveBeenCalledWith('tvState', expect.any(Function));
    expect(app.plugin.list).toHaveBeenCalledTimes(3);
  });

  it('reads the stored TVs again on each read', async () => {
    nativeApp();
    const { service } = reach();
    expect(service.tvs()).toEqual([]);

    store(LINKS, { native: 'tv' });
    await service.read();

    expect(service.tvs()).toEqual([{ tvId: 'tv', answers: null }]);
  });

  it('survives an app that refuses to list its TVs', async () => {
    const app = nativeApp();
    app.plugin.list.mockRejectedValue(new Error('refused'));
    store(LINKS, { native: 'tv' });
    const { service } = reach();

    await expect(service.read()).resolves.toBeUndefined();

    expect(service.tvs()).toEqual([{ tvId: 'tv', answers: null }]);
  });

  it('follows each connection change the app tells', async () => {
    const app = nativeApp();
    store(LINKS, { first: 'tv', second: null });
    const { service } = reach();
    await service.read();
    const answers = () => service.tvs().map((tv) => tv.answers);
    expect(answers()).toEqual([null, null]);

    app.emit('second', true);
    expect(service.tvs()).toEqual([
      { tvId: 'tv', answers: null },
      { tvId: null, answers: true },
    ]);

    app.emit('first', true);
    expect(answers()).toEqual([true, true]);

    app.emit('second', false);
    expect(answers()).toEqual([true, null]);
  });

  it('keeps the same list when a change tells nothing new', async () => {
    const app = nativeApp([{ id: 'native', reachable: true }]);
    store(LINKS, { native: 'tv' });
    const { service } = reach();
    await service.read();
    const before = service.tvs();

    app.emit('native', true);
    app.emit('unknown', false);

    expect(service.tvs()).toBe(before);
  });
});
