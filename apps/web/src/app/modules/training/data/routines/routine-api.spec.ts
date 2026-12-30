import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { APP_CONFIG } from '../../../../core/config/app-config';
import { PROGRAM_PATH, ROUTINES_PATH, RoutineApi, routinePath } from './routine-api';
import { TEMPLATES_DTO } from './routine-data-test-kit';

const TEMPLATES_URL = `${APP_CONFIG.apiBase}/v1/training/routine-templates`;

describe('routine-api paths', () => {
  it('builds the routine and program paths', () => {
    expect(ROUTINES_PATH).toBe(`${APP_CONFIG.apiBase}/v1/training/routines`);
    expect(PROGRAM_PATH).toBe(`${APP_CONFIG.apiBase}/v1/training/program`);
  });

  it('URI-encodes routine ids', () => {
    expect(routinePath('rotina A/1?x=á')).toBe(
      `${ROUTINES_PATH}/rotina%20A%2F1%3Fx%3D%C3%A1`,
    );
  });
});

describe('RoutineApi.templates', () => {
  let api: RoutineApi;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    api = TestBed.inject(RoutineApi);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  it('gets and returns the routine templates payload', async () => {
    const result = api.templates();
    const request = http.expectOne(TEMPLATES_URL);

    expect(request.request.method).toBe('GET');
    request.flush(TEMPLATES_DTO);

    expect(await result).toEqual(TEMPLATES_DTO);
  });

  it('propagates HTTP errors', async () => {
    const result = api.templates();
    http.expectOne(TEMPLATES_URL).flush(
      { message: 'Unavailable' },
      { status: 503, statusText: 'Service Unavailable' },
    );

    await expect(result).rejects.toMatchObject({ status: 503 });
  });
});
