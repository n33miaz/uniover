import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { TvShareApi } from './tv-share-api';

const BASE = '/api/v1/tv';

describe('TvShareApi', () => {
  let api: TvShareApi;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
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
});
