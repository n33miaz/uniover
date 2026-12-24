import { HttpErrorResponse, provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { SessionState } from '../../../core/session/session-state';
import { makeTv } from '../tv-test-kit';
import { type FakeTvPlugin, createFakeTvPlugin, nativeError } from './transport/fake-tv-plugin';
import { PhoneTvs } from './transport/phone-tvs';
import { TvInputs, inputLabel, inputPort, parseInputs } from './tv-inputs';
import { TvSelection } from './tv-selection';

const LIST = {
  inputs: [{ id: 'tvinput.hdmi1', kind: 'hdmi', number: 1, name: 'Videogame' }],
  current: 'tvinput.hdmi1',
};
const settle = () => new Promise((resolve) => setTimeout(resolve));

describe('the names of the inputs', () => {
  it('uses the name the TV gives and, without it, the connector', () => {
    const { inputs, current } = parseInputs({
      inputs: [
        ...LIST.inputs,
        { id: 'a', kind: 'hdmi', number: 2, name: ' ' },
        { id: 'b', kind: 'av' },
        { id: 'c', kind: 'av', number: 2 },
        { id: 'd', kind: 'antenna', number: null, name: null },
        { id: 'e', kind: 'new-kind' },
        { kind: 'hdmi', number: 9 },
        null,
      ],
    });
    expect(inputs.map(inputLabel)).toEqual([
      'Videogame',
      'HDMI 2',
      'AV',
      'AV 2',
      'Antena',
      'Outra entrada',
    ]);
    expect(inputPort(inputs[0])).toBe('HDMI 1');
    expect(current).toBeNull();
  });

  it('takes an answer without a list as a TV that lists nothing', () => {
    expect(parseInputs(null)).toEqual({ inputs: [], current: null });
    expect(parseInputs({ inputs: 'x' })).toEqual({ inputs: [], current: null });
  });
});

describe('TvInputs', () => {
  let http: HttpTestingController;
  let plugin: FakeTvPlugin | null;
  let inputs: TvInputs;

  beforeEach(() => {
    localStorage.clear();
    plugin = null;
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    http = TestBed.inject(HttpTestingController);
    TestBed.inject(SessionState).setUser({
      id: '1',
      email: '1@example.com',
      displayName: '1',
      role: 'owner',
    });
  });
  afterEach(() => {
    http.verify();
    plugin?.remove();
    localStorage.clear();
  });

  const byPc = (capabilities: string[]) => {
    TestBed.inject(TvSelection).setTvs([makeTv('casa', { isDefault: true, capabilities })]);
    inputs = TestBed.inject(TvInputs);
  };
  const presence = async () => {
    http.expectOne('/api/v1/tv/presence?tvId=casa').flush(null);
    await settle();
  };

  it('reads and changes by the PC, with someone in front of the remote', async () => {
    byPc(['tv.remote', 'tv.inputs.v1']);
    expect(inputs.listable()).toBe(true);
    const list = inputs.list();
    await presence();
    http.expectOne('/api/v1/tv/inputs/refresh?tvId=casa').flush(LIST);
    expect(await list).toEqual(LIST);

    const change = inputs.select('tvinput.hdmi1');
    await presence();
    const sent = http.expectOne('/api/v1/tv/inputs/select?tvId=casa');
    expect(sent.request.body).toEqual({ inputId: 'tvinput.hdmi1' });
    sent.flush({ ok: true });
    await change;
  });

  it('does not offer the list for an older agent, and keeps the key where the agent declares it', () => {
    byPc(['tv.remote', 'tv.key.INPUT']);
    expect(inputs.listable()).toBe(false);
    expect(inputs.menuKey()).toBe(true);
    byPc(['tv.remote']);
    expect(inputs.menuKey()).toBe(false);
  });

  const byPhone = async (account: string | null, family = 'roku') => {
    plugin = createFakeTvPlugin(['key', 'text', 'launch', 'apps', 'inputs']);
    const calls = plugin.tellsInputs(LIST);
    plugin.has('n1', 'Sala', family);
    plugin.install();
    plugin.info.mockResolvedValue({
      version: 2,
      needsPermission: false,
      families: [
        { id: 'roku', features: ['key', 'apps', 'inputs'] },
        { id: 'android', features: ['key'] },
      ],
    });
    const phones = TestBed.inject(PhoneTvs);
    await phones.start();
    await phones.keep({ id: 'n1', family, name: 'Sala' }, account);
    TestBed.inject(TvSelection).setTvs(
      account ? [makeTv(account, { isDefault: true, capabilities: [] })] : [...phones.deviceTvs()],
    );
    inputs = TestBed.inject(TvInputs);
    return calls;
  };

  it('reads and changes by the phone alone, with no call to the server', async () => {
    const calls = await byPhone(null);
    plugin!.state('n1');
    expect(inputs.listable()).toBe(true);
    expect(await inputs.list()).toEqual(LIST);
    await inputs.select('tvinput.hdmi1');
    expect(calls.selectInput).toHaveBeenCalledWith({ id: 'n1', input: 'tvinput.hdmi1' });
  });

  it('offers an Android TV of the phone only after the TV accepted its debugging port', async () => {
    await byPhone(null, 'android');
    plugin!.state('n1', { adb: 'missing' });
    expect(inputs.listable()).toBe(false);
    expect(inputs.menuKey()).toBe(true);
    plugin!.state('n1', { adb: 'granted' });
    expect(inputs.listable()).toBe(true);
  });

  it('goes to the PC only when the phone sent nothing', async () => {
    const calls = await byPhone('casa');
    plugin!.state('n1');
    calls.inputs.mockRejectedValueOnce(nativeError('unreachable'));
    const list = inputs.list();
    await settle();
    await presence();
    http.expectOne('/api/v1/tv/inputs/refresh?tvId=casa').flush(LIST);
    expect(await list).toEqual(LIST);

    calls.selectInput.mockRejectedValueOnce(nativeError('uncertain'));
    const error = await inputs.select('tvinput.hdmi1').catch((reason: unknown) => reason);
    expect((error as HttpErrorResponse).status).toBe(504);
  });
});
