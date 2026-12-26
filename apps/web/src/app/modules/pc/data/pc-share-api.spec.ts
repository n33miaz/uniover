import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { PcShareApi } from './pc-share-api';

const BASE = '/api/v1/pc';
const GONE = { status: 404, statusText: 'Not Found' };

describe('PcShareApi (shared with this account)', () => {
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

  it('accepts with the secret in the body and never in the address', async () => {
    const accepted = api.accept('segredo');
    const post = http.expectOne({ method: 'POST', url: `${BASE}/share-links/accept` });
    expect(post.request.body).toEqual({ secret: 'segredo' });
    expect(post.request.urlWithParams).not.toContain('segredo');
    post.flush({ pcId: 'p1', name: 'Mesa', scopes: ['control', 'screen'] });
    expect(await accepted).toEqual({ pcId: 'p1', name: 'Mesa', scopes: ['control', 'screen'] });
  });

  it('takes a computer it no longer has as given back, and tells any other failure', async () => {
    const url = `${BASE}/pcs/pc%2F1/membership`;
    const left = api.leave('pc/1');
    http.expectOne({ method: 'DELETE', url }).flush(null, GONE);
    await expect(left).resolves.toBeUndefined();
    const failed = api.leave('pc/1');
    http.expectOne({ method: 'DELETE', url }).flush(null, { status: 500, statusText: 'Error' });
    await expect(failed).rejects.toBeDefined();
  });

  it('only a 404 about that computer proves the access is gone', async () => {
    const url = `${BASE}/status?pcId=p1`;
    const gone = api.isGone('p1');
    http.expectOne(url).flush(null, GONE);
    expect(await gone).toBe(true);
    const silent = api.isGone('p1');
    http.expectOne(url).error(new ProgressEvent('error'));
    expect(await silent).toBe(false);
  });
});
