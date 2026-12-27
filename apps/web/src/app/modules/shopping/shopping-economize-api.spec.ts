import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';
import {
  type EconomizeAdvice,
  type EconomizeImport,
  ShoppingEconomizeApi,
} from './shopping-economize-api';

const ADVICE = '/api/v1/shopping/advice';
const IMPORT = '/api/v1/shopping/import/economize';
const FILE = '/api/v1/shopping/import/economize/file';

const state: EconomizeImport = {
  running: false,
  finished: true,
  imported: 12,
  existing: 3,
  ignored: 1,
  error: null,
};

describe('ShoppingEconomizeApi', () => {
  let api: ShoppingEconomizeApi;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    api = TestBed.inject(ShoppingEconomizeApi);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  it('passes the day advice through', async () => {
    const advice: EconomizeAdvice = {
      available: true,
      reason: null,
      generatedAt: '2026-12-27T08:00:00Z',
      status: 'ok',
      bestDay: '2026-12-28',
      bestDayWeekday: 'segunda',
      free: null,
    };
    const done = api.advice();
    const request = http.expectOne(ADVICE);
    expect(request.request.method).toBe('GET');
    request.flush(advice);
    expect(await done).toEqual(advice);
  });

  it('says the advice is unavailable when the API refuses it', async () => {
    const done = api.advice();
    http.expectOne(ADVICE).flush(null, { status: 403, statusText: 'proibido' });
    await expect(done).rejects.toBeDefined();
  });

  it('rejects the advice promise when there is no answer', async () => {
    const done = api.advice();
    http.expectOne(ADVICE).error(new ErrorEvent('sem rede'));
    await expect(done).rejects.toBeDefined();
  });

  it('starts the import with no body and resolves to nothing', async () => {
    const done = api.startImport();
    const request = http.expectOne(IMPORT);
    expect(request.request.method).toBe('POST');
    expect(request.request.body).toBeNull();
    request.flush(null, { status: 202, statusText: 'aceito' });
    expect(await done).toBeNull();
  });

  it('rejects the start-import promise on a server error', async () => {
    const done = api.startImport();
    http.expectOne(IMPORT).flush(null, { status: 500, statusText: 'erro' });
    await expect(done).rejects.toBeDefined();
  });

  it('returns the state of the import', async () => {
    const done = api.importState();
    const request = http.expectOne(IMPORT);
    expect(request.request.method).toBe('GET');
    request.flush(state);
    expect(await done).toEqual(state);
  });

  it('rejects the state promise when there is no answer', async () => {
    const done = api.importState();
    http.expectOne(IMPORT).error(new ErrorEvent('sem rede'));
    await expect(done).rejects.toBeDefined();
  });

  it('sends the exported file and returns the import state', async () => {
    const file = { trips: [] };
    const done = api.importFile(file);
    const request = http.expectOne(FILE);
    expect(request.request.method).toBe('POST');
    expect(request.request.body).toEqual(file);
    request.flush(state);
    expect(await done).toEqual(state);
  });

  it('rejects the import-file promise on a server error', async () => {
    const done = api.importFile({ trips: [] });
    http.expectOne(FILE).flush(null, { status: 500, statusText: 'erro' });
    await expect(done).rejects.toBeDefined();
  });
});
