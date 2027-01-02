import { HttpErrorResponse, provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { QrApprovalApi } from './qr-approval-api';
import { APP_CONFIG } from '../../core/config/app-config';

describe('QrApprovalApi', () => {
  let api: QrApprovalApi;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: APP_CONFIG, useValue: { apiBase: '/api' } },
      ],
    });
    api = TestBed.inject(QrApprovalApi);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  const PREFERENCES = '/api/v1/identity/me/preferences';

  it('issues GET and returns true when alwaysConfirmQrLogin is present and true', async () => {
    const read = api.get();
    const request = http.expectOne(PREFERENCES);
    expect(request.request.method).toBe('GET');
    request.flush({ alwaysConfirmQrLogin: true });
    expect(await read).toBe(true);
  });

  it('issues GET and returns false when alwaysConfirmQrLogin is present and false', async () => {
    const read = api.get();
    const request = http.expectOne(PREFERENCES);
    request.flush({ alwaysConfirmQrLogin: false });
    expect(await read).toBe(false);
  });

  it('issues GET and returns null when alwaysConfirmQrLogin is absent (older API compatibility)', async () => {
    const read = api.get();
    const request = http.expectOne(PREFERENCES);
    request.flush({ version: 0, home: null });
    expect(await read).toBeNull();
  });

  it('propagates HTTP errors from get()', async () => {
    const read = api.get();
    const request = http.expectOne(PREFERENCES);
    request.flush('Not Found', { status: 404, statusText: 'Not Found' });
    await expect(read).rejects.toThrow(HttpErrorResponse);
  });

  it('issues PATCH with alwaysConfirmQrLogin: true and password: null, returns true', async () => {
    const written = api.set(true);
    const request = http.expectOne({ method: 'PATCH', url: PREFERENCES });
    expect(request.request.body).toEqual({ alwaysConfirmQrLogin: true, password: null });
    request.flush({ alwaysConfirmQrLogin: true });
    expect(await written).toBe(true);
  });

  it('issues PATCH with alwaysConfirmQrLogin: false and password: "secret-pass", returns false', async () => {
    const written = api.set(false, 'secret-pass');
    const request = http.expectOne({ method: 'PATCH', url: PREFERENCES });
    expect(request.request.body).toEqual({ alwaysConfirmQrLogin: false, password: 'secret-pass' });
    request.flush({ alwaysConfirmQrLogin: false });
    expect(await written).toBe(false);
  });

  it('propagates HTTP errors from set()', async () => {
    const written = api.set(false, 'secret-pass');
    const request = http.expectOne({ method: 'PATCH', url: PREFERENCES });
    request.flush('Unauthorized', { status: 401, statusText: 'Unauthorized' });
    await expect(written).rejects.toThrow(HttpErrorResponse);
  });
});
