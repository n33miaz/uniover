import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { APP_CONFIG } from '../config/app-config';
import { DIRECT_USAGE_FLUSH_MS, DIRECT_USAGE_MAX_SECONDS, DirectUsage } from './direct-usage';

describe('DirectUsage', () => {
  const url = (session: string) => `${APP_CONFIG.apiBase}/v1/pc/rtc/${session}/usage`;

  function setup() {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    return { usage: TestBed.inject(DirectUsage), http: TestBed.inject(HttpTestingController) };
  }

  afterEach(() => vi.useRealTimers());

  it('counts seconds with input, not messages, and reports them a minute later', () => {
    vi.useFakeTimers();
    const { usage, http } = setup();
    const start = 1_700_000_000_000;

    // Um arrasto: 100 movimentos em 1 s contam um segundo; mais dois segundos com tecla.
    for (let i = 0; i < 100; i++) usage.note('s1', start + i * 10);
    usage.note('s1', start + 1_200);
    usage.note('s1', start + 2_500);
    http.expectNone(url('s1'));

    vi.advanceTimersByTime(DIRECT_USAGE_FLUSH_MS);
    const request = http.expectOne(url('s1'));
    expect(request.request.method).toBe('POST');
    expect(request.request.body).toEqual({ totalSeconds: 3 });
    request.flush(null, { status: 204, statusText: 'No Content' });

    // Mais um segundo: o próximo envio leva o TOTAL da sessão (repetir não soma de novo na API).
    usage.note('s1', start + 70_000);
    vi.advanceTimersByTime(DIRECT_USAGE_FLUSH_MS);
    const next = http.expectOne(url('s1'));
    expect(next.request.body).toEqual({ totalSeconds: 4 });
    next.flush(null, { status: 204, statusText: 'No Content' });

    // Sem novidade, nada sai.
    usage.flush();
    http.verify();
  });

  it('reports what is left when the channel closes, with keepalive when the page is leaving', () => {
    const { usage, http } = setup();
    usage.note('s1', 1_000);
    usage.note('s1', 2_000);

    usage.flush({ ended: 's1', keepalive: true });
    const request = http.expectOne(url('s1'));
    expect(request.request.body).toEqual({ totalSeconds: 2 });
    expect(request.request.keepalive).toBe(true);
    request.flush(null, { status: 204, statusText: 'No Content' });

    // Nada pendente: fechar de novo não manda nada.
    usage.flush({ ended: 's1' });
    http.verify();
  });

  it('never sends without a session, caps one report, and ignores a failed report', () => {
    const { usage, http } = setup();
    usage.note(null, 1_000);
    usage.flush();
    http.verify();

    for (let i = 0; i < DIRECT_USAGE_MAX_SECONDS + 50; i++) usage.note('s2', i * 1_000);
    usage.flush();
    const request = http.expectOne(url('s2'));
    expect(request.request.body).toEqual({ totalSeconds: DIRECT_USAGE_MAX_SECONDS });
    expect(() => request.flush(null, { status: 404, statusText: 'Not Found' })).not.toThrow();
    http.verify();
  });

  it('starts a new total for a closed session, even within the same second', () => {
    const { usage, http } = setup();
    usage.note('s1', 1_000);
    usage.note('s1', 2_000);
    usage.flush({ ended: 's1' });
    http.expectOne(url('s1')).flush(null, { status: 204, statusText: 'No Content' });

    usage.note('s1', 2_000);
    usage.flush();
    const request = http.expectOne(url('s1'));
    expect(request.request.body).toEqual({ totalSeconds: 1 });
    request.flush(null, { status: 204, statusText: 'No Content' });
    http.verify();
  });

  it('encodes a session id with URL characters', () => {
    const { usage, http } = setup();
    usage.note('s/1?a=b', 1_000);
    usage.flush();

    http.expectOne(url('s%2F1%3Fa%3Db')).flush(null, { status: 204, statusText: 'No Content' });
    http.verify();
  });

  it('keeps the total of one session when another one closes', () => {
    const { usage, http } = setup();
    usage.note('s1', 1_000);
    usage.note('s2', 1_000);
    usage.note('s2', 2_000);

    usage.flush({ ended: 's1' });
    const first = http.expectOne(url('s1'));
    expect(first.request.body).toEqual({ totalSeconds: 1 });
    first.flush(null, { status: 204, statusText: 'No Content' });
    const second = http.expectOne(url('s2'));
    expect(second.request.body).toEqual({ totalSeconds: 2 });
    second.flush(null, { status: 204, statusText: 'No Content' });

    usage.note('s2', 3_000);
    usage.flush();
    const next = http.expectOne(url('s2'));
    expect(next.request.body).toEqual({ totalSeconds: 3 });
    next.flush(null, { status: 204, statusText: 'No Content' });
    http.verify();
  });

  it('keeps only the latest resume-to-ready measure', () => {
    const { usage } = setup();
    const name = 'direct.resume-to-ready';
    const latestStart = performance.now();

    usage.noteResume(0);
    usage.noteResume(latestStart);

    const measures = performance.getEntriesByName(name, 'measure');
    expect(measures).toHaveLength(1);
    expect(measures[0].startTime).toBeCloseTo(latestStart);
    performance.clearMeasures(name);
  });

  it('stays silent when there is no HTTP client at all', () => {
    TestBed.configureTestingModule({});
    const usage = TestBed.inject(DirectUsage);
    usage.note('s1', 1_000);
    expect(() => usage.flush()).not.toThrow();
  });
});
