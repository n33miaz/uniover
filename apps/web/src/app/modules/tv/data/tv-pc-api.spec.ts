import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { TvPcApi } from './tv-pc-api';

describe('TvPcApi', () => {
  let api: TvPcApi;
  let http: HttpTestingController;
  const OPEN = '/api/v1/tv/tvs/sala/open';

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    api = TestBed.inject(TvPcApi);
    http = TestBed.inject(HttpTestingController);
  });
  afterEach(() => http.verify());

  const opened = async (body: object) => {
    const answer = api.open('sala', false);
    http.expectOne(OPEN).flush({ tvId: null, pc: 'Notebook', inUseTv: null, ...body });
    return answer;
  };

  it('asks for the TV, and only says that it may be in use when the person said so', async () => {
    const first = api.open('sala', false);
    const plain = http.expectOne(OPEN);
    expect([plain.request.method, plain.request.body]).toEqual(['POST', {}]);
    plain.flush({ status: 'ok', tvId: 'pc' });
    expect(await first).toEqual({ status: 'ok', tvId: 'pc' });

    const second = api.open('sala', true);
    const taken = http.expectOne(OPEN);
    expect(taken.request.body).toEqual({ evenIfInUse: true });
    taken.flush({ status: 'ok', tvId: 'sala' });
    await second;
  });

  it('reads who is there and which PC looked', async () => {
    expect(await opened({ status: 'in_use', inUseTv: 'Quarto' })).toEqual({
      status: 'in_use',
      inUseTv: 'Quarto',
    });
    expect(await opened({ status: 'not_found' })).toEqual({ status: 'not_found', pc: 'Notebook' });
    expect(await opened({ status: 'failed' })).toEqual({ status: 'failed' });
  });

  it.each(['unlinked', 'unsupported', 'offline', 'something-new'])(
    'leaves %s to the search of the PCs',
    async (status) => expect(await opened({ status })).toEqual({ status: 'search' }),
  );

  it('tells an API that does not know the TV from one that did not answer', async () => {
    const missing = api.open('sala', false);
    http.expectOne(OPEN).flush(null, { status: 404, statusText: 'Not Found' });
    expect(await missing).toEqual({ status: 'search' });

    const silent = api.open('sala', false);
    http.expectOne(OPEN).error(new ProgressEvent('error'));
    expect(await silent).toEqual({ status: 'failed' });
  });
});
