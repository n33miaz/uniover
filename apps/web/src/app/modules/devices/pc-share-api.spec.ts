import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { optionsOf, PcShareApi, scopesWith } from './pc-share-api';

const LINK = {
  id: 'link-1',
  createdAt: '2026-12-25T10:00:00Z',
  expiresAt: '2026-12-27T10:00:00Z',
  scopes: ['control', 'power'] as const,
};

const HISTORY = {
  at: '2026-12-25T12:00:00Z',
  action: 'pc_lock',
  outcome: 'success',
  userId: 'user-1',
  displayName: 'Alice',
  memberId: null,
  memberName: null,
};

describe('PcShareApi', () => {
  let api: PcShareApi;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    api = TestBed.inject(PcShareApi);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  it('always includes control and orders the enabled options', () => {
    expect(scopesWith(new Set())).toEqual(['control']);
    expect(scopesWith(new Set(['power', 'screen']))).toEqual(['control', 'screen', 'power']);
  });

  it('keeps only recognized optional scopes', () => {
    expect(optionsOf(['power', 'control', 'other', 'screen', 'screen'])).toEqual(
      new Set(['screen', 'power']),
    );
    expect(optionsOf(['control', 'unknown'])).toEqual(new Set());
  });

  it('loads links with encoded PC path and normalized scopes', async () => {
    const pending = api.links('desk/one ?');
    http.expectOne('/api/v1/pc/pcs/desk%2Fone%20%3F/share-links').flush({
      items: [{ ...LINK, scopes: ['power', 'control', 'future-scope'] }],
    });
    expect(await pending).toEqual([LINK]);
  });

  it('loads the history for the requested PC', async () => {
    const pending = api.history('pc-1');
    http.expectOne('/api/v1/pc/pcs/pc-1/history').flush({ items: [HISTORY] });
    expect(await pending).toEqual([HISTORY]);
  });

  it.each([
    [403, false],
    [404, false],
    [429, true],
    [503, true],
  ])('reports support from the links endpoint status %s', async (status, offered) => {
    const pending = api.offered('pc-1');
    http.expectOne('/api/v1/pc/pcs/pc-1/share-links').flush(null, {
      status,
      statusText: 'response',
    });
    expect(await pending).toBe(offered);
  });

  it('treats a network failure as an unanswered capability check', async () => {
    const pending = api.offered('pc-1');
    http.expectOne('/api/v1/pc/pcs/pc-1/share-links').error(new ProgressEvent('error'));
    expect(await pending).toBe(true);
  });

  it('rejects link and history reads when their HTTP requests fail', async () => {
    const links = api.links('pc-1');
    http.expectOne('/api/v1/pc/pcs/pc-1/share-links').flush(null, {
      status: 500,
      statusText: 'server error',
    });
    await expect(links).rejects.toMatchObject({ status: 500 });

    const history = api.history('pc-1');
    http.expectOne('/api/v1/pc/pcs/pc-1/history').flush(null, {
      status: 500,
      statusText: 'server error',
    });
    await expect(history).rejects.toMatchObject({ status: 500 });
  });
});
