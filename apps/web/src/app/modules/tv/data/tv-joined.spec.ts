import {
  HttpBackend,
  HttpErrorResponse,
  type HttpRequest,
  HttpResponse,
  provideHttpClient,
} from '@angular/common/http';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { NEVER, of, throwError } from 'rxjs';
import { ConnectivityService } from '../../../core/connectivity/connectivity.service';
import { SessionState } from '../../../core/session/session-state';
import { StreamService } from '../../../core/sse/stream.service';
import { FailureHelpService } from '../../../shared/ui/help-sheet/failure-help.service';
import { LivrePhoneStore } from '../livre/data/livre-phone';
import { makeTv } from '../tv-test-kit';
import { type FakeTvPlugin, createFakeTvPlugin } from './transport/fake-tv-plugin';
import { PhoneTvs, phoneTvsStorageKey } from './transport/phone-tvs';
import { TvPrefs, tvPrefsStorageKey } from './tv-prefs';
import { TvSelection, tvSelectedStorageKey } from './tv-selection';
import { TvStore } from './tv-store';

/** The record of the phone, and the TV of the PC that it was joined to. */
const PHONE = { ...makeTv('celular'), agentSlug: null, appOnly: true, online: false };
const PC = makeTv('pc', { isDefault: true });
const AFTER = { items: [PC], joined: [{ id: 'celular', tvId: 'pc' }] };
const HOT = { power: 'on', volume: 22, connection: 'hot', agentOnline: true };
const joined = () =>
  new HttpErrorResponse({
    status: 404,
    error: { type: 'https://uniover.app/problems/tv-joined', status: 404, tvId: 'pc' },
  });

describe('a record without a PC joined to the TV of a PC', () => {
  let plugin: FakeTvPlugin;
  let store: TvStore;
  let list: unknown;
  /** The server no longer knows the record by its own id. */
  let gone: boolean;
  let asked: string[];

  const handle = (request: HttpRequest<unknown>) => {
    const path = request.urlWithParams.replace(/^\/api\/v1\/tv/, '');
    asked.push(`${request.method} ${path}`);
    if (gone && request.params.get('tvId') === 'celular') return throwError(joined);
    const body = path.startsWith('/tvs') ? list : path.startsWith('/state') ? HOT : null;
    return of(new HttpResponse({ status: 200, body }));
  };
  const reads = () => asked.filter((path) => path.startsWith('GET /tvs')).length;
  const settle = async () => {
    for (let turn = 0; turn < 4; turn++) {
      for (let i = 0; i < 40; i++) await Promise.resolve();
      TestBed.tick();
    }
  };
  const keep = (key: string, value: unknown) => localStorage.setItem(key, JSON.stringify(value));
  const start = async () => {
    store = TestBed.inject(TvStore);
    store.start();
    await settle();
  };

  beforeEach(() => {
    localStorage.clear();
    asked = [];
    gone = false;
    list = AFTER;
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    plugin = createFakeTvPlugin();
    plugin.has('n1');
    plugin.install();
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        { provide: HttpBackend, useValue: { handle } },
        { provide: StreamService, useValue: { open: () => NEVER } },
        {
          provide: ConnectivityService,
          useValue: { online: signal(true), serverState: signal('ok'), quiet: () => false },
        },
      ],
    });
    TestBed.inject(SessionState).setUser({
      id: '1',
      email: '1@example.com',
      displayName: '1',
      role: 'owner',
    });
    keep(phoneTvsStorageKey('1'), { n1: 'celular' });
    keep(tvSelectedStorageKey('1'), { id: 'celular', isDefault: false, appOnly: true });
  });

  afterEach(() => {
    store.stop();
    plugin.remove();
    localStorage.clear();
  });

  it('carries what this device keeps of the record: the TV in use, the choices and TV Livre', async () => {
    keep(tvPrefsStorageKey('1', 'celular'), { vibration: false });
    const livre = TestBed.inject(LivrePhoneStore);
    livre.keep('celular', { photo: 'AQID', changed: true });
    list = { ...AFTER, items: [makeTv('casa', { isDefault: true }), { ...PC, isDefault: false }] };
    await start();
    expect(TestBed.inject(TvSelection).tvId()).toBe('pc');
    expect(TestBed.inject(TvPrefs).vibration()).toBe(false);
    expect([livre.photo('pc'), livre.changed('pc')]).toEqual(['AQID', true]);
    expect([livre.photo('celular'), livre.changed('celular')]).toEqual([null, false]);
    expect(TestBed.inject(PhoneTvs).find('pc')?.nativeId).toBe('n1');
    expect(plugin.forget).not.toHaveBeenCalled();
    expect(await store.sendKey('OK')).toBe(true);
    expect(plugin.key).toHaveBeenCalled();
  });

  it('leaves alone what this device already has of the TV that stays', async () => {
    keep(tvPrefsStorageKey('1', 'celular'), { vibration: false });
    keep(tvPrefsStorageKey('1'), { vibration: true });
    const livre = TestBed.inject(LivrePhoneStore);
    livre.keep('celular', { photo: 'AQID', changed: true });
    livre.keep('pc', { photo: 'BAUG' });
    keep(tvSelectedStorageKey('1'), { id: 'casa', isDefault: false });
    list = { ...AFTER, items: [PC, makeTv('casa')] };
    await start();
    expect(TestBed.inject(TvSelection).tvId()).toBe('casa');
    expect(localStorage.getItem(tvPrefsStorageKey('1'))).toBe('{"vibration":true}');
    expect([livre.photo('pc'), livre.changed('pc')]).toEqual(['BAUG', true]);
  });

  it('reads the list again, once, when a request says that the record was joined', async () => {
    const open = vi.spyOn(TestBed.inject(FailureHelpService), 'open');
    // The TV has a PC as far as this list tells, so the key goes to the server.
    plugin.remove();
    list = { items: [makeTv('celular')] };
    keep(tvSelectedStorageKey('1'), { id: 'celular', isDefault: false });
    await start();
    const before = reads();
    list = AFTER;
    gone = true;
    expect(await store.sendKey('OK')).toBe(false);
    await settle();
    // Once for the answer, and once more because the screen opens the other TV.
    expect(reads()).toBe(before + 2);
    expect(open).not.toHaveBeenCalled();
    expect(store.selectedTv()?.id).toBe('pc');
    expect(await store.sendKey('OK')).toBe(true);
  });

  it('does not ask in a loop when the list goes on showing the record', async () => {
    const open = vi.spyOn(TestBed.inject(FailureHelpService), 'open');
    plugin.remove();
    list = { items: [makeTv('celular')] };
    keep(tvSelectedStorageKey('1'), { id: 'celular', isDefault: false });
    await start();
    const before = reads();
    gone = true;
    await store.sendKey('OK');
    await settle();
    expect(reads()).toBe(before + 1);
    expect(open).not.toHaveBeenCalled();
    await store.sendKey('OK');
    await settle();
    expect(reads()).toBe(before + 1);
    expect(open).toHaveBeenCalledOnce();
  });

  it('a refused read of the layout keeps the pairing of the phone', async () => {
    list = { items: [PHONE] };
    await start();
    const before = reads();
    list = AFTER;
    gone = true;
    TestBed.inject(TvPrefs);
    await settle();
    expect(reads()).toBe(before + 2);
    expect(plugin.forget).not.toHaveBeenCalled();
    expect(TestBed.inject(PhoneTvs).linkedTo('n1')).toBe('pc');
    expect(TestBed.inject(TvSelection).tvId()).toBe('pc');
  });
});
