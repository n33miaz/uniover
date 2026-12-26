import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { AuthApi } from '../auth/auth-api';
import { AuthService } from '../auth/auth.service';
import { SessionState } from '../session/session-state';
import { TvPeople } from './tv-people';

const BASE = '/api/v1/tv';

describe('TvPeople', () => {
  let api: TvPeople;
  let http: HttpTestingController;
  const guests = vi.fn();
  const authorized = vi.fn();

  beforeEach(() => {
    guests.mockReset().mockResolvedValue([]);
    authorized.mockReset().mockImplementation((call: (token: string) => unknown) => call('token'));
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: AuthApi, useValue: { guests } },
        { provide: AuthService, useValue: { authorized } },
      ],
    });
    api = TestBed.inject(TvPeople);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  it('lists every member, also one whose name is not known', async () => {
    const members = api.members('t1');
    http
      .expectOne({ method: 'GET', url: `${BASE}/tvs/t1/members` })
      .flush({ userIds: ['a', 'b'], members: [{ userId: 'a', displayName: 'Alice' }] });
    expect(await members).toEqual([
      { userId: 'a', displayName: 'Alice' },
      { userId: 'b', displayName: '' },
    ]);
  });

  const settle = () => new Promise((resolve) => setTimeout(resolve));
  const read = (userIds: string[]) =>
    http
      .expectOne({ method: 'GET', url: `${BASE}/tvs/t1/members` })
      .flush({ userIds, members: [] });
  const write = () => http.expectOne({ method: 'PUT', url: `${BASE}/tvs/t1/members` });

  it('sends several changes in one request and keeps who joined in the meantime', async () => {
    const changed = api.change(
      't1',
      new Map([
        ['b', false],
        ['c', true],
        ['d', true],
      ]),
    );
    read(['a', 'b', 'joined-by-link']);
    await settle();
    const put = write();
    expect(put.request.body).toEqual({ userIds: ['a', 'joined-by-link', 'c', 'd'] });
    put.flush({ userIds: ['a', 'c', 'd', 'joined-by-link'], members: [] });
    expect(await changed).toEqual(['a', 'c', 'd', 'joined-by-link']);
  });

  it('reads the list again after the confirmation, which may take a while', async () => {
    // What the session does with a refusal that asks for the passkey: confirm and repeat the whole call.
    authorized.mockImplementation(async (call: (token: string) => Promise<unknown>) => {
      try {
        return await call('before');
      } catch {
        return call('after');
      }
    });
    const changed = api.change('t1', new Map([['c', true]]));
    read(['a']);
    await settle();
    write().flush({}, { status: 403, statusText: 'Forbidden' });
    await settle();
    read(['a', 'joined-by-link']);
    await settle();
    const put = write();
    expect(put.request.body).toEqual({ userIds: ['a', 'joined-by-link', 'c'] });
    expect(put.request.headers.get('Authorization')).toBe('Bearer after');
    put.flush({ userIds: ['a', 'c', 'joined-by-link'], members: [] });
    await changed;
  });

  it('writes nothing over an answer that is not a list', async () => {
    const changed = api.change('t1', new Map([['c', true]]));
    http.expectOne({ method: 'GET', url: `${BASE}/tvs/t1/members` }).flush({});
    await expect(changed).rejects.toThrow();
    http.expectNone({ method: 'PUT' });
  });

  it('joins the active people with who uses the TV, also an account that is not one of them', async () => {
    TestBed.inject(SessionState).setUser({
      id: 'me',
      email: 'me@example.com',
      displayName: 'Alice',
      role: 'owner',
    });
    const person = (id: string, over: object = {}) => ({
      id,
      displayName: id.toUpperCase(),
      email: `${id}@example.com`,
      createdAt: '2026-10-19T15:00:00Z',
      disabledAt: null,
      pausedAt: null,
      permissions: ['module:tv'],
      ...over,
    });
    guests.mockResolvedValue([
      person('b'),
      person('c', { permissions: ['module:training'], pausedAt: '2026-12-01T10:00:00Z' }),
      person('gone', { disabledAt: '2026-12-01T10:00:00Z' }),
    ]);
    const people = api.people('t1');
    http.expectOne({ method: 'GET', url: `${BASE}/tvs/t1/members` }).flush({
      userIds: ['me', 'b', 'x'],
      members: [{ userId: 'b', displayName: 'B' }],
    });
    expect(await people).toEqual([
      { id: 'b', name: 'B', uses: true, paused: false, opensTv: true },
      { id: 'c', name: 'C', uses: false, paused: true, opensTv: false },
      { id: 'x', name: '', uses: true, paused: false, opensTv: true },
    ]);
    // A TV that does not exist yet has nobody, and nothing is asked about it.
    expect((await api.people(null)).map(({ id, uses }) => [id, uses])).toEqual([
      ['b', false],
      ['c', false],
    ]);
    localStorage.clear();
  });
});
