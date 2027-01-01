import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { ACCESS_DEADLINES_MS, TvPhoneAccessApi } from './tv-phone-access-api';

const BEGIN = '/api/v1/tv/tvs/sala/phone-access';
const OFFER = {
  status: 'ok',
  agentId: 'pc-sala',
  tvId: 'nearby-1',
  transferId: '00000000-0000-4000-8000-000000000001',
  publicKey: 'chave-publica-inventada',
};

describe('TvPhoneAccessApi', () => {
  let api: TvPhoneAccessApi;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    api = TestBed.inject(TvPhoneAccessApi);
    http = TestBed.inject(HttpTestingController);
  });
  afterEach(() => {
    http.verify();
    vi.useRealTimers();
  });

  it('begins for one PC and gives the offer exactly as it came', async () => {
    const begun = api.begin('sala', 'pc-sala');
    const call = http.expectOne(BEGIN);
    expect([call.request.method, call.request.body]).toEqual(['POST', { agentSlug: 'pc-sala' }]);
    call.flush({ ...OFFER, other: 1 });
    const { status: _status, ...values } = OFFER;
    expect(await begun).toEqual(values);
  });

  it.each([
    'already_allowed',
    'busy',
    'no_screen',
    'tv_not_selected',
    'drop_pending',
    'offline',
    'unsupported',
    'failed',
  ])('says why a delivery did not begin: %s', async (status) => {
    const begun = api.begin('sala', 'pc-sala');
    http.expectOne(BEGIN).flush({ status });
    expect(await begun).toBe(status);
  });

  it.each<[string, object]>([
    ['an outcome this version does not know', { status: 'novo' }],
    ['an offer without the key', { ...OFFER, publicKey: null }],
  ])('takes %s as a failure', async (_name, body) => {
    const begun = api.begin('sala', 'pc-sala');
    http.expectOne(BEGIN).flush(body);
    expect(await begun).toBe('failed');
  });

  it.each([
    [0, 'no_answer', 'unknown'],
    [503, 'no_answer', 'unknown'],
    [404, 'gone', 'gone'],
    [429, 'limit', 'limit'],
    [400, 'failed', 'sealed_invalid'],
  ])('reads the refusal %i of both routes', async (status, begin, put) => {
    const fail = (url: string) => {
      const call = http.expectOne(url);
      if (status === 0) call.error(new ProgressEvent('error'));
      else call.flush({ status }, { status, statusText: 'x' });
    };
    const begun = api.begin('sala', 'pc-sala');
    fail(BEGIN);
    expect(await begun).toBe(begin);
    const sent = api.put('sala', OFFER.transferId, 'selado');
    fail(`${BEGIN}/put`);
    expect(await sent).toBe(put);
  });

  it.each([
    'ok',
    'busy',
    'expired',
    'sealed_invalid',
    'tv_not_selected',
    'tv_unreachable',
    'tv_standby',
    'phone_permission_refused',
    'offline',
    'failed',
    'unknown',
  ])('sends once and reads the outcome %s', async (status) => {
    const sent = api.put('sala', OFFER.transferId, 'selado');
    const call = http.expectOne(`${BEGIN}/put`);
    expect(call.request.body).toEqual({ transferId: OFFER.transferId, sealed: 'selado' });
    call.flush({ status });
    expect(await sent).toBe(status);
  });

  it('never calls an outcome it does not know a failure: the PC may have the permission', async () => {
    const sent = api.put('sala', OFFER.transferId, 'selado');
    http.expectOne(`${BEGIN}/put`).flush({ status: 'novo' });
    expect(await sent).toBe('unknown');
  });

  it('stops waiting for a route that does not answer, after the PC had its time', async () => {
    vi.useFakeTimers();
    const begun = api.begin('sala', 'pc-sala');
    http.expectOne(BEGIN);
    await vi.advanceTimersByTimeAsync(ACCESS_DEADLINES_MS.begin);
    expect(await begun).toBe('no_answer');
    const sent = api.put('sala', OFFER.transferId, 'selado');
    http.expectOne(`${BEGIN}/put`);
    await vi.advanceTimersByTimeAsync(ACCESS_DEADLINES_MS.put);
    expect(await sent).toBe('unknown');
  });
});
