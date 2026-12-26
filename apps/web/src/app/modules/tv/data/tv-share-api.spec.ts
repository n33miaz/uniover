import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { AuthApi } from '../../../core/auth/auth-api';
import { AuthService } from '../../../core/auth/auth.service';
import { SessionState } from '../../../core/session/session-state';
import { TvShareApi } from './tv-share-api';

const BASE = '/api/v1/tv';

describe('TvShareApi', () => {
  let api: TvShareApi;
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
    api = TestBed.inject(TvShareApi);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  it('creates, lists and revokes the links of one TV', async () => {
    const created = api.createLink('tv/1');
    const post = http.expectOne({ method: 'POST', url: `${BASE}/tvs/tv%2F1/share-links` });
    post.flush({ id: 'l1', secret: 's', expiresAt: '2026-12-25T10:00:00Z' });
    expect((await created).secret).toBe('s');

    const links = api.links('t1');
    http
      .expectOne({ method: 'GET', url: `${BASE}/tvs/t1/share-links` })
      .flush({ items: [{ id: 'l1', createdAt: 'a', expiresAt: 'b' }] });
    expect(await links).toHaveLength(1);

    const revoked = api.revokeLink('t1', 'l1');
    http.expectOne({ method: 'DELETE', url: `${BASE}/tvs/t1/share-links/l1` }).flush(null);
    await revoked;
  });

  it('accepts with the secret in the body and never in the address', async () => {
    const accepted = api.accept('segredo');
    const post = http.expectOne({ method: 'POST', url: `${BASE}/share-links/accept` });
    expect(post.request.body).toEqual({ secret: 'segredo' });
    expect(post.request.urlWithParams).not.toContain('segredo');
    post.flush({ tvId: 't1', name: 'Sala' });
    expect((await accepted).tvId).toBe('t1');
  });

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

  it('removes one person from the list the server has now, not from the one on the screen', async () => {
    const removed = api.removeMember('t1', 'b');
    http
      .expectOne({ method: 'GET', url: `${BASE}/tvs/t1/members` })
      .flush({ userIds: ['a', 'b', 'c'], members: [] });
    await Promise.resolve();
    await Promise.resolve();
    const put = http.expectOne({ method: 'PUT', url: `${BASE}/tvs/t1/members` });
    expect(put.request.body).toEqual({ userIds: ['a', 'c'] });
    put.flush({ userIds: ['a', 'c'], members: [] });
    await removed;
  });

  const settle = () => new Promise((resolve) => setTimeout(resolve));
  const read = (userIds: string[]) =>
    http
      .expectOne({ method: 'GET', url: `${BASE}/tvs/t1/members` })
      .flush({ userIds, members: [] });
  const write = () => http.expectOne({ method: 'PUT', url: `${BASE}/tvs/t1/members` });

  it('sends several changes in one request and keeps who joined in the meantime', async () => {
    const changed = api.changeMembers(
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
    const changed = api.changeMembers('t1', new Map([['c', true]]));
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
    localStorage.clear();
  });
});
