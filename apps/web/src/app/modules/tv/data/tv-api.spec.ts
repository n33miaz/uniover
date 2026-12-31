import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { SessionState } from '../../../core/session/session-state';
import { TvApi, tvEventsPath } from './tv-api';
import { type FakeTvPlugin, createFakeTvPlugin } from './transport/fake-tv-plugin';
import { PhoneTvs } from './transport/phone-tvs';
import { TvSelection } from './tv-selection';
import type { TvShortcut } from './tv-types';

const SHORTCUT = {
  id: 'a1',
  position: 1,
  package: 'p',
  tvLabel: null,
  customLabel: null,
  enabled: true,
  installed: true,
};

describe('TvApi', () => {
  let api: TvApi;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    api = TestBed.inject(TvApi);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  it('asks for the cleanup with a POST without body and returns what the agent reported', async () => {
    const result = api.cleanup();
    const request = http.expectOne('/api/v1/tv/cleanup');
    expect(request.request.method).toBe('POST');
    expect(request.request.body).toBeNull();
    const report = {
      ok: true,
      latencyMs: 8000,
      closedApps: 6,
      freedMb: 382,
      memoryBeforeMb: 214,
      memoryAfterMb: 596,
      failedSteps: ['force-stop:com.exemplo.player'],
    };
    request.flush(report);
    expect(await result).toEqual(report);
  });

  it('reads the latest persisted cleanup result', async () => {
    const result = api.latestCleanup();
    const request = http.expectOne('/api/v1/tv/cleanup/latest');
    expect(request.request.method).toBe('GET');
    request.flush({ result: 'completed', startedAt: '2026-10-27T16:05:00Z', freedMb: 120 });
    expect((await result)?.freedMb).toBe(120);
  });

  it('counts prior PC pairings even when the PC is offline or revoked', async () => {
    const noPc = api.hasPcPairingHistory();
    const request = http.expectOne('/api/v1/devices/agents');
    expect(request.request.method).toBe('GET');
    request.flush([]);
    await expect(noPc).resolves.toBe(false);

    const revokedPc = api.hasPcPairingHistory();
    http.expectOne('/api/v1/devices/agents').flush([{ online: false, revoked: true }]);
    await expect(revokedPc).resolves.toBe(true);
  });

  it('reads and normalizes the state', async () => {
    const state = api.state();
    const request = http.expectOne('/api/v1/tv/state');
    expect(request.request.method).toBe('GET');
    request.flush({
      power: 'on',
      volume: '15',
      app: null,
      connection: 'hibernating',
      agentOnline: true,
      updatedAt: null,
    });
    expect(await state).toMatchObject({ volume: 15, connection: 'hibernating' });
  });

  it('rejects a state in an unexpected shape', async () => {
    const state = api.state();
    http.expectOne('/api/v1/tv/state').flush('lixo');
    await expect(state).rejects.toThrow();
  });

  it('lists the shortcuts in position order', async () => {
    const list = api.shortcuts();
    http.expectOne('/api/v1/tv/shortcuts').flush([
      { ...SHORTCUT, id: 'b', position: 2 },
      { ...SHORTCUT, id: 'a', position: 1 },
    ]);
    expect((await list).map((item) => item.id)).toEqual(['a', 'b']);
  });

  it('asks the TV for the pairing code with an empty body', async () => {
    const done = api.pair();
    const request = http.expectOne('/api/v1/tv/pair');
    expect(request.request.method).toBe('POST');
    expect(request.request.body).toEqual({});
    request.flush({ ok: true, latencyMs: 5 });
    await done;
  });

  it('delivers the typed code in the body, never in the URL', async () => {
    const done = api.pair('A1B2C3');
    const request = http.expectOne('/api/v1/tv/pair');
    expect(request.request.method).toBe('POST');
    expect(request.request.body).toEqual({ code: 'A1B2C3' });
    expect(request.request.urlWithParams).not.toContain('A1B2C3');
    request.flush({ ok: true, latencyMs: 5 });
    await done;
  });

  it('tells the computer the pairing sheet was closed with a cancel body', async () => {
    const done = api.cancelPair();
    const request = http.expectOne('/api/v1/tv/pair');
    expect(request.request.method).toBe('POST');
    expect(request.request.body).toEqual({ cancel: true });
    request.flush({ ok: true, latencyMs: 5 });
    await done;
  });

  it('wakes with a POST and no body', async () => {
    const done = api.wake();
    const request = http.expectOne('/api/v1/tv/wake');
    expect(request.request.method).toBe('POST');
    request.flush(null, { status: 202, statusText: 'Accepted' });
    await done;
  });

  it.each(['on', 'already_on', 'waking', 'uncertain'])(
    'turns the TV on with a POST and no body, and tells "%s"',
    async (outcome) => {
      const done = api.powerOn();
      const request = http.expectOne('/api/v1/tv/power/on');
      expect(request.request.method).toBe('POST');
      expect(request.request.body).toBeNull();
      request.flush({ ok: true, latencyMs: 30, outcome });
      expect(await done).toBe(outcome);
    },
  );

  it('tells no outcome when the computer only warmed the session (202)', async () => {
    const done = api.powerOn();
    http.expectOne('/api/v1/tv/power/on').flush(null, { status: 202, statusText: 'Accepted' });
    expect(await done).toBeNull();
  });

  it('signals presence with a POST and no body', async () => {
    const done = api.presence();
    const request = http.expectOne('/api/v1/tv/presence');
    expect(request.request.method).toBe('POST');
    expect(request.request.body).toBeNull();
    request.flush(null, { status: 202, statusText: 'Accepted' });
    await done;
  });

  it('sends a key as JSON', async () => {
    const done = api.sendKey('VOLUME_UP');
    const request = http.expectOne('/api/v1/tv/keys');
    expect(request.request.method).toBe('POST');
    expect(request.request.body).toEqual({ key: 'VOLUME_UP', direction: null });
    request.flush({ ok: true, latencyMs: 30 });
    await done;
  });

  it('powers off with a single POST to its own route', async () => {
    const done = api.powerOff();
    const request = http.expectOne('/api/v1/tv/power/off');
    expect(request.request.method).toBe('POST');
    request.flush({ ok: true, latencyMs: 30 });
    await done;
  });

  it('powers off without a body for the request of before and reads the outcome', async () => {
    const done = api.powerOff();
    const request = http.expectOne('/api/v1/tv/power/off');
    expect(request.request.body).toBeNull();
    request.flush({ ok: true, latencyMs: 30, outcome: 'sent' });
    await expect(done).resolves.toBe('sent');
  });

  it('asks for the safe power off explicitly and returns what the server says happened', async () => {
    const done = api.powerOff(true);
    const request = http.expectOne('/api/v1/tv/power/off');
    expect(request.request.method).toBe('POST');
    expect(request.request.body).toEqual({ mode: 'safe' });
    request.flush({ ok: true, latencyMs: 30, outcome: 'already_off' });
    await expect(done).resolves.toBe('already_off');
  });

  it('reads, changes and cancels the selected TV schedule with its version', async () => {
    const read = api.powerSchedule();
    const get = http.expectOne('/api/v1/tv/power/schedule');
    expect(get.request.method).toBe('GET');
    get.flush({ active: null, last: null });
    expect((await read).active).toBeNull();

    const save = api.savePowerSchedule('2026-10-27T02:00:00.000Z', 'America/Sao_Paulo', 3);
    const put = http.expectOne('/api/v1/tv/power/schedule');
    expect(put.request.method).toBe('PUT');
    expect(put.request.body).toEqual({
      dueAtUtc: '2026-10-27T02:00:00.000Z',
      timeZone: 'America/Sao_Paulo',
      version: 3,
    });
    put.flush({ id: 'agendamento', version: 4 });
    expect((await save).version).toBe(4);

    const cancel = api.cancelPowerSchedule(4);
    const del = http.expectOne('/api/v1/tv/power/schedule?version=4');
    expect(del.request.method).toBe('DELETE');
    del.flush(null, { status: 204, statusText: 'No Content' });
    await cancel;
  });

  it('treats an answer without an outcome (older server) as sent', async () => {
    const done = api.powerOff(true);
    http.expectOne('/api/v1/tv/power/off').flush({ ok: true, latencyMs: 30 });
    await expect(done).resolves.toBe('sent');
  });

  it('sends the text, launches a shortcut and refreshes the list', async () => {
    const text = api.sendText('batman');
    const sent = http.expectOne('/api/v1/tv/text');
    expect(sent.request.body).toEqual({ text: 'batman' });
    sent.flush({ ok: true, latencyMs: 1 });
    await text;

    const launch = api.launch('a b');
    http.expectOne('/api/v1/tv/shortcuts/a%20b/launch').flush({ ok: true, latencyMs: 1 });
    await launch;

    const refresh = api.refreshShortcuts();
    http.expectOne('/api/v1/tv/shortcuts/refresh').flush({ ok: true, latencyMs: 1 });
    await refresh;
  });

  it('asks the agent to rebind the ADB registration to the device of now, with no body', async () => {
    const rebind = api.rebindAdb();
    const request = http.expectOne('/api/v1/tv/adb/rebind');
    expect(request.request.method).toBe('POST');
    expect(request.request.body).toBeNull();
    request.flush({ ok: true, latencyMs: 1 });
    await rebind;
  });

  it('asks to open one screen of the closed list, with the name of the contract and nothing else', async () => {
    const wifi = api.openSettings('WIFI');
    const sent = http.expectOne('/api/v1/tv/settings/open');
    expect(sent.request.method).toBe('POST');
    expect(sent.request.body).toEqual({ screen: 'WIFI' });
    sent.flush({ ok: true, latencyMs: 1 });
    await wifi;

    const settings = api.openSettings('SETTINGS');
    const second = http.expectOne('/api/v1/tv/settings/open');
    expect(second.request.body).toEqual({ screen: 'SETTINGS' });
    second.flush({ ok: true, latencyMs: 1 });
    await settings;
  });

  it('edits a shortcut sending only what changes', async () => {
    const rename = api.updateShortcut('a1', { customLabel: 'Sala' });
    const patch = http.expectOne('/api/v1/tv/shortcuts/a1');
    expect(patch.request.method).toBe('PATCH');
    expect(patch.request.body).toEqual({ customLabel: 'Sala', enabled: null });
    patch.flush({ ...SHORTCUT, customLabel: 'Sala' });
    expect((await rename).customLabel).toBe('Sala');

    const hide = api.updateShortcut('a1', { enabled: false });
    const second = http.expectOne('/api/v1/tv/shortcuts/a1');
    expect(second.request.body).toEqual({ customLabel: null, enabled: false });
    second.flush({ ...SHORTCUT, enabled: false });
    const hidden = await hide;
    // Tirar do controle não desinstala o app: ele continua podendo ser aberto.
    expect(hidden.enabled).toBe(false);
    expect(hidden.installed).toBe(true);
  });

  it('reads the answer of an edit without "installed" (an older server) as installed when it is active', async () => {
    const legacy: Partial<TvShortcut> = { ...SHORTCUT };
    delete legacy.installed;
    const pin = api.updateShortcut('a1', { enabled: true });
    http.expectOne('/api/v1/tv/shortcuts/a1').flush({ ...legacy, enabled: true });
    expect((await pin).installed).toBe(true);
  });

  describe('with several TVs', () => {
    const tv = (id: string, isDefault: boolean) => ({
      id,
      name: id,
      isDefault,
      agentSlug: null,
      kind: 'android' as const,
      online: true,
      capabilities: [],
    });
    const choose = (id: string) => {
      TestBed.inject(SessionState).setUser({ id: 'c', email: 'c@x.y', displayName: 'C' });
      const selection = TestBed.inject(TvSelection);
      selection.setTvs([tv('casa', true), tv('amigo', false)]);
      selection.select(id);
    };

    beforeEach(() => localStorage.clear());
    afterEach(() => localStorage.clear());

    it('asks the state, the shortcuts and the commands of the chosen TV', async () => {
      choose('amigo');
      const state = api.state();
      http.expectOne('/api/v1/tv/state?tvId=amigo').flush({ agentOnline: true });
      await state;
      const shortcuts = api.shortcuts();
      http.expectOne('/api/v1/tv/shortcuts?tvId=amigo').flush([]);
      await shortcuts;

      const key = api.sendKey('HOME');
      const sent = http.expectOne('/api/v1/tv/keys?tvId=amigo');
      expect(sent.request.body).toEqual({ key: 'HOME', direction: null });
      sent.flush({});
      await key;

      const off = api.powerOff();
      http.expectOne('/api/v1/tv/power/off?tvId=amigo').flush({});
      await off;
      const wake = api.wake();
      http
        .expectOne('/api/v1/tv/wake?tvId=amigo')
        .flush(null, { status: 202, statusText: 'Accepted' });
      await wake;
      const clean = api.cleanup();
      http.expectOne('/api/v1/tv/cleanup?tvId=amigo').flush({});
      await clean;
      const pair = api.pair();
      http.expectOne('/api/v1/tv/pair?tvId=amigo').flush({ ok: true, latencyMs: 5 });
      await pair;
      const settings = api.openSettings('WIFI');
      http.expectOne('/api/v1/tv/settings/open?tvId=amigo').flush({});
      await settings;
      const launch = api.launch('a1');
      http.expectOne('/api/v1/tv/shortcuts/a1/launch?tvId=amigo').flush({});
      await launch;
      const refresh = api.refreshShortcuts();
      http.expectOne('/api/v1/tv/shortcuts/refresh?tvId=amigo').flush({});
      await refresh;
      const order = api.reorderShortcuts(['a1']);
      http.expectOne('/api/v1/tv/shortcuts/order?tvId=amigo').flush([SHORTCUT]);
      await order;
      const text = api.sendText('oi');
      http.expectOne('/api/v1/tv/text?tvId=amigo').flush({});
      await text;
      const rename = api.updateShortcut('a1', { enabled: false });
      http.expectOne('/api/v1/tv/shortcuts/a1?tvId=amigo').flush(SHORTCUT);
      await rename;
    });

    it('names the only TV of the account in a command', async () => {
      choose('casa');
      TestBed.inject(TvSelection).setTvs([tv('casa', true)]);
      const off = api.powerOff();
      http.expectOne('/api/v1/tv/power/off?tvId=casa').flush({});
      await off;
    });

    it('reads the TV id at the moment of the call: a request already sent stays with its TV', async () => {
      choose('amigo');
      const first = api.state();
      const request = http.expectOne('/api/v1/tv/state?tvId=amigo');
      TestBed.inject(TvSelection).select('casa');
      request.flush({ agentOnline: true });
      await first;
      const second = api.state();
      http.expectOne('/api/v1/tv/state?tvId=casa').flush({ agentOnline: true });
      await second;
    });

    it('leaves the list of TVs without a tv id (it is where the id comes from)', async () => {
      choose('amigo');
      const list = api.tvs();
      const request = http.expectOne('/api/v1/tv/tvs?followsJoined=true');
      expect(request.request.method).toBe('GET');
      request.flush({ items: [tv('casa', true)] });
      expect((await list).map((item) => item.id)).toEqual(['casa']);
    });

    it('refuses a list in an unexpected format', async () => {
      const list = api.tvs();
      http.expectOne('/api/v1/tv/tvs?followsJoined=true').flush({ itens: [] });
      await expect(list).rejects.toThrow();
    });
  });

  it('sends nothing extra while the list of TVs is unknown', async () => {
    const state = api.state();
    http.expectOne('/api/v1/tv/state').flush({ agentOnline: true });
    await state;
    const key = api.sendKey('HOME');
    http.expectOne('/api/v1/tv/keys').flush({});
    await key;
  });

  it('builds the events path with the TV id only when there is one', () => {
    expect(tvEventsPath(null)).toBe('/api/v1/tv/events');
    expect(tvEventsPath('a b')).toBe('/api/v1/tv/events?tvId=a%20b');
  });
});

describe('TvApi with a TV only of this phone', () => {
  let plugin: FakeTvPlugin;
  let api: TvApi;
  let http: HttpTestingController;

  const setUp = async (features?: string[]) => {
    localStorage.clear();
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
    const phones = TestBed.inject(PhoneTvs);
    await phones.start();
    await phones.keep({ id: 'n1', family: 'android', name: 'Sala' }, null);
    TestBed.inject(TvSelection).setTvs(phones.deviceTvs());
    api = TestBed.inject(TvApi);
    http = TestBed.inject(HttpTestingController);
  };

  afterEach(() => {
    // Nenhum pedido ao servidor: ele não conhece esta TV.
    http.verify();
    plugin.remove();
    localStorage.clear();
  });

  it('asks the server nothing about it', async () => {
    await setUp();
    plugin.state('n1', { volume: 40 });
    expect(await api.state()).toMatchObject({ connection: 'hot', volume: 40, agentOnline: false });
    expect(await api.shortcuts()).toEqual([]);
    expect(await api.powerSchedule()).toEqual({ active: null, last: null });
    expect(await api.latestCleanup()).toBeNull();
    expect(await api.layout('phone:n1')).toBeNull();
    await api.wake();
    expect(await api.powerOn()).toBeNull();
    await api.presence();
    await api.refreshShortcuts();
    await api.sendKey('OK');
    expect(plugin.key).toHaveBeenCalledWith({ id: 'n1', key: 'OK' });
  });

  it('lists the apps the TV itself told', async () => {
    await setUp(['key', 'launch', 'apps']);
    expect(await api.shortcuts()).toMatchObject([
      { id: 'com.example.app', tvLabel: 'Exemplo', position: 1, installed: true, enabled: true },
    ]);
  });
});
