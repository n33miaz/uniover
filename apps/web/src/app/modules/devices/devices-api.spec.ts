import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { DevicesApi } from './devices-api';

describe('DevicesApi', () => {
  let api: DevicesApi;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    api = TestBed.inject(DevicesApi);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  it('cancels the request of a connection nobody waits for anymore', async () => {
    const cancel = new AbortController();
    const status = api.connectStatus('install-1', 20, cancel.signal);
    const request = http.expectOne('/api/v1/devices/connect/sessions/install-1?wait=20');
    cancel.abort();
    expect(request.cancelled).toBe(true);
    await expect(status).rejects.toThrow();
  });

  it('lists the agents', async () => {
    const list = api.list();
    const request = http.expectOne('/api/v1/devices/agents');
    expect(request.request.method).toBe('GET');
    request.flush([
      {
        id: 'a1',
        slug: 'agent:pc',
        name: 'PC',
        platform: 'windows',
        createdAt: 'x',
        revoked: false,
      },
    ]);
    expect((await list).map((a) => a.name)).toEqual(['PC']);
  });

  it('reads the last beacon and the last refused handshake of each agent', async () => {
    const read = api.beacons();
    const request = http.expectOne('/api/v1/devices/agents/beacons');
    expect(request.request.method).toBe('GET');
    request.flush({
      items: [
        {
          agentId: 'a1',
          stage: 'child_spawn',
          code: 'crash_loop',
          detail: null,
          at: '2026-11-02T08:00:00Z',
          firstFailAt: '2026-11-02T08:00:00Z',
          count: 3,
          verified: false,
          version: '0.42.10',
          os: 'windows',
          rejectReason: 'invalid_token',
          rejectedAt: '2026-11-02T09:00:00Z',
        },
      ],
    });
    expect(await read).toEqual([
      {
        agentId: 'a1',
        stage: 'child_spawn',
        code: 'crash_loop',
        at: '2026-11-02T08:00:00Z',
        rejectReason: 'invalid_token',
        rejectedAt: '2026-11-02T09:00:00Z',
      },
    ]);
  });

  it('approves with a JSON body carrying the code, the name and who the TV is for', async () => {
    const done = api.approve('BCDF2345', 'PC de casa', 'TV de Ana', ['g1']);
    const request = http.expectOne('/api/v1/devices/pairing/approve');
    expect(request.request.method).toBe('POST');
    expect(request.request.body).toEqual({
      userCode: 'BCDF2345',
      name: 'PC de casa',
      tvName: 'TV de Ana',
      tvMemberIds: ['g1'],
    });
    request.flush({ id: 'a1', slug: 'agent:pc', name: 'PC de casa', platform: 'windows' });
    await done;
  });

  it('sends createTv=false when approving a PC without a TV', async () => {
    const done = api.approve('BCDF2345', 'PC de casa', null, [], false);
    const request = http.expectOne('/api/v1/devices/pairing/approve');
    expect(request.request.method).toBe('POST');
    expect(request.request.body).toEqual({
      userCode: 'BCDF2345',
      name: 'PC de casa',
      tvName: null,
      tvMemberIds: [],
      createTv: false,
    });
    request.flush({ id: 'a1', slug: 'agent:pc', name: 'PC de casa', platform: 'windows' });
    await done;
  });

  it('tells the API when the own PC comes without a TV', () => {
    void api.approveOwn('BCDF2345', null, false);
    const request = http.expectOne('/api/v1/devices/pairing/approve-own');
    expect(request.request.body).toEqual({
      userCode: 'BCDF2345',
      name: null,
      tvName: null,
      createTv: false,
    });
    request.flush({ id: 'a1', slug: 'agent:pc', name: 'PC', platform: 'windows' });
  });

  it('approves his own PC with only the code and the TV name (no people, no default)', async () => {
    const done = api.approveOwn('BCDF2345', 'TV de Raphael');
    const request = http.expectOne('/api/v1/devices/pairing/approve-own');
    expect(request.request.method).toBe('POST');
    expect(request.request.body).toEqual({
      userCode: 'BCDF2345',
      name: null,
      tvName: 'TV de Raphael',
    });
    request.flush({ id: 'a1', slug: 'agent:pc', name: 'PC', platform: 'windows' });
    await done;
  });

  it('denies with a JSON body', async () => {
    const done = api.deny('BCDF2345');
    const request = http.expectOne('/api/v1/devices/pairing/deny');
    expect(request.request.body).toEqual({ userCode: 'BCDF2345' });
    request.flush(null, { status: 204, statusText: 'No Content' });
    await done;
  });

  it('revokes with a JSON body, never an empty one', async () => {
    const done = api.revoke('a1');
    const request = http.expectOne('/api/v1/devices/agents/a1/revoke');
    expect(request.request.method).toBe('POST');
    expect(request.request.body).toEqual({ reason: null });
    request.flush({ id: 'a1', revoked: true });
    await done;
  });

  it('lists and revokes the computers of the account through its own routes', async () => {
    const list = api.listOwn();
    const read = http.expectOne('/api/v1/devices/agents/own');
    expect(read.request.method).toBe('GET');
    read.flush([{ id: 'a1', name: 'PC' }]);
    expect((await list).map((pc) => pc.id)).toEqual(['a1']);

    const done = api.revokeOwn('a 1');
    const write = http.expectOne('/api/v1/devices/agents/a%201/revoke-own');
    expect(write.request.method).toBe('POST');
    expect(write.request.body).toEqual({ reason: null });
    write.flush({ id: 'a 1', revoked: true });
    await done;
  });

  it('renames a computer of the account and returns the stored name', async () => {
    const done = api.renameOwn('a 1', ' Sala ');
    const write = http.expectOne('/api/v1/devices/agents/a%201/rename-own');
    expect(write.request.method).toBe('POST');
    expect(write.request.body).toEqual({ name: ' Sala ' });
    write.flush({ id: 'a 1', name: 'Sala' });
    expect(await done).toBe('Sala');
  });

  it('asks for the log with a JSON body and reads the numbers the API may send as text', async () => {
    const done = api.logs('a 1');
    const request = http.expectOne('/api/v1/devices/agents/a%201/logs');
    expect(request.request.method).toBe('POST');
    expect(request.request.body).toEqual({ lines: 300 });
    request.flush({ text: 'a\nb', lines: '2', truncated: true, at: '2026-10-24T14:00:00Z' });
    expect(await done).toEqual({
      text: 'a\nb',
      lines: 2,
      truncated: true,
      at: '2026-10-24T14:00:00Z',
    });
  });

  it('asks for as many lines as the caller wants', async () => {
    const done = api.logs('a1', 50);
    const request = http.expectOne('/api/v1/devices/agents/a1/logs');
    expect(request.request.body).toEqual({ lines: 50 });
    request.flush({ text: '', lines: 0, truncated: false, at: 'x' });
    await done;
  });

  it.each(['update', 'restart'] as const)('asks to %s with a JSON body', async (action) => {
    const done = api.maintain('a1', action);
    const request = http.expectOne('/api/v1/devices/agents/a1/maintenance');
    expect(request.request.method).toBe('POST');
    expect(request.request.body).toEqual({ action });
    request.flush({ action, accepted: true });
    await done;
  });
});
