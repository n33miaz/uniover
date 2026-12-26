import {
  HttpClient,
  HttpContext,
  HttpErrorResponse,
  HttpRequest,
  provideHttpClient,
  withInterceptors,
} from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { connectivityInterceptor } from './connectivity.interceptor';
import { ConnectivityService } from './connectivity.service';
import { QUIET_REQUEST } from './quiet-request';

describe('QUIET_REQUEST', () => {
  let http: HttpClient;
  let backend: HttpTestingController;
  let connectivity: ConnectivityService;

  const quiet = () => new HttpContext().set(QUIET_REQUEST, true);

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(withInterceptors([connectivityInterceptor])),
        provideHttpClientTesting(),
      ],
    });
    http = TestBed.inject(HttpClient);
    backend = TestBed.inject(HttpTestingController);
    connectivity = TestBed.inject(ConnectivityService);
    vi.spyOn(connectivity, 'reportRequestFailure');
    vi.spyOn(connectivity, 'reportRequestSuccess');
  });

  afterEach(() => backend.verify());

  it('is off unless a request asks for it', () => {
    expect(new HttpRequest('GET', '/api/x').context.get(QUIET_REQUEST)).toBe(false);
  });

  it('survives a clone of the request', () => {
    const request = new HttpRequest('GET', '/api/x', { context: quiet() });
    const clone = request.clone({ setHeaders: { 'x-sample': '1' } });
    expect(clone.context.get(QUIET_REQUEST)).toBe(true);
  });

  it('adds no header to the request it marks', () => {
    http.get('/api/x', { context: quiet() }).subscribe();
    const { request } = backend.expectOne('/api/x');
    expect(request.headers.keys()).toEqual([]);
    expect(request.context.get(QUIET_REQUEST)).toBe(true);
  });

  it('delivers the response without reporting a success', () => {
    let body: unknown;
    http.get('/api/x', { context: quiet() }).subscribe((value) => (body = value));
    backend.expectOne('/api/x').flush({ ok: true });
    expect(body).toEqual({ ok: true });
    expect(connectivity.reportRequestSuccess).not.toHaveBeenCalled();
  });

  it('delivers a network error without reporting a failure', () => {
    let failure: HttpErrorResponse | undefined;
    http
      .get('/api/x', { context: quiet() })
      .subscribe({ error: (error: HttpErrorResponse) => (failure = error) });
    backend.expectOne('/api/x').error(new ProgressEvent('error'), { status: 0 });
    expect(failure?.status).toBe(0);
    expect(connectivity.reportRequestFailure).not.toHaveBeenCalled();
  });

  it('silences only the marked request among those in flight', () => {
    http.get('/api/quiet', { context: quiet() }).subscribe();
    http.get('/api/loud').subscribe();
    backend.expectOne('/api/quiet').flush({});
    backend.expectOne('/api/loud').flush({});
    expect(connectivity.reportRequestSuccess).toHaveBeenCalledTimes(1);
  });

  it('reports a request that sets the mark to false', () => {
    const context = new HttpContext().set(QUIET_REQUEST, false);
    http.get('/api/x', { context }).subscribe({ error: () => undefined });
    backend.expectOne('/api/x').error(new ProgressEvent('error'), { status: 0 });
    expect(connectivity.reportRequestFailure).toHaveBeenCalledTimes(1);
  });
});
