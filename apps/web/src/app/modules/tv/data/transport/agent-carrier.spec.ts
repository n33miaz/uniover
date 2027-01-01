import { HttpErrorResponse, provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { TvDirect } from '../tv-direct';
import { TvPcBack } from '../tv-pc-back';
import { TvSelection } from '../tv-selection';
import { AgentCarrier } from './agent-carrier';
import type { TvCommand } from './tv-carrier';

const KEY: TvCommand = { kind: 'key', key: 'OK' };
const TEXT: TvCommand = { kind: 'text', text: 'filme' };
const LAUNCH: TvCommand = { kind: 'launch', id: 'a1', package: 'com.example.app' };
const SETTINGS: TvCommand = { kind: 'settings', screen: 'WIFI' };
const POWER_OFF: TvCommand = { kind: 'power-off', safe: true };

describe('AgentCarrier', () => {
  const direct = {
    canUse: vi.fn<TvDirect['canUse']>(),
    command: vi.fn<TvDirect['command']>(),
    trackCloud: vi.fn(<T>(call: Promise<T>) => call),
  };
  let carrier: AgentCarrier;
  let http: HttpTestingController;

  const request = (path: string) => http.expectOne(`/api/v1/tv/${path}?tvId=casa`);
  const rejection = (work: Promise<unknown>) =>
    work.then(
      () => null,
      (error: unknown) => error,
    );

  beforeEach(() => {
    direct.canUse.mockReset().mockReturnValue(false);
    direct.command.mockReset().mockResolvedValue(true);
    direct.trackCloud.mockClear();
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: TvDirect, useValue: direct },
        { provide: TvSelection, useValue: { tvId: signal('casa') } },
      ],
    });
    carrier = TestBed.inject(AgentCarrier);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  it('tells that the PC is back only when a command gets through', async () => {
    const back = vi.fn();
    TestBed.inject(TvPcBack).listen(back);
    const refused = rejection(carrier.send(KEY, 'casa'));
    request('keys').flush({ reconnecting: true }, { status: 503, statusText: 'x' });
    await refused;
    expect(back).not.toHaveBeenCalled();
    const sent = carrier.send(LAUNCH, 'casa');
    request('shortcuts/a1/launch').flush(null);
    await sent;
    expect(back).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['keys', KEY],
    ['text', TEXT],
  ])(
    'sends to %s by the API a command of another TV, though the channel is open',
    async (path, command) => {
      direct.canUse.mockReturnValue(true);
      const sent = carrier.send(command, 'outra');
      http.expectOne(`/api/v1/tv/${path}?tvId=outra`).flush(null);
      expect(await sent).toBeNull();
      expect(direct.command).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['keys', KEY],
    ['text', TEXT],
  ])('sends to %s by the API when the open channel took nothing', async (path, command) => {
    direct.canUse.mockReturnValue(true);
    direct.command.mockResolvedValue(false);
    const sent = carrier.send(command, 'casa');
    await Promise.resolve();
    request(path).flush(null);
    expect(await sent).toBeNull();
    expect(direct.command).toHaveBeenCalledTimes(1);
    expect(direct.trackCloud).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['keys', KEY],
    ['text', TEXT],
    ['shortcuts/a1/launch', LAUNCH],
    ['settings/open', SETTINGS],
    ['power/off', POWER_OFF],
  ])(
    'gives each touch sent to %s its own id, also when it repeats the last one',
    async (path, command) => {
      const ids = new Set<string | null>();
      for (let touch = 0; touch < 3; touch++) {
        const sent = carrier.send(command, 'casa');
        const asked = request(path);
        expect(asked.request.headers.get('X-Operation-Id')).toMatch(/^[0-9a-f]{16}$/);
        ids.add(asked.request.headers.get('X-Operation-Id'));
        asked.flush(null);
        await sent;
      }
      expect(ids.size).toBe(3);
    },
  );

  it.each([
    ['shortcuts/a1/launch', LAUNCH],
    ['settings/open', SETTINGS],
  ])('returns no outcome for %s, whatever the API answers', async (path, command) => {
    const sent = carrier.send(command, 'casa');
    request(path).flush({ ok: true, latencyMs: 1, outcome: 'off' });
    expect(await sent).toBeNull();
    expect(direct.trackCloud).not.toHaveBeenCalled();
  });

  it.each([
    ['keys', KEY],
    ['text', TEXT],
    ['shortcuts/a1/launch', LAUNCH],
    ['settings/open', SETTINGS],
    ['power/off', POWER_OFF],
  ])('rejects with the error of the API when %s fails', async (path, command) => {
    const failed = rejection(carrier.send(command, 'casa'));
    request(path).flush(null, { status: 503, statusText: 'off' });
    const error = await failed;
    expect(error).toBeInstanceOf(HttpErrorResponse);
    expect(error).toMatchObject({ status: 503 });
  });
});
