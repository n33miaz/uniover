import { HttpClient, provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { PreferencesApi } from './preferences-api';

const URL = '/api/v1/identity/me/preferences';
const HINT_URL = '/api/v1/identity/me/install-hint';

describe('PreferencesApi', () => {
  describe('with the HTTP client', () => {
    let api: PreferencesApi;
    let http: HttpTestingController;

    beforeEach(() => {
      TestBed.configureTestingModule({
        providers: [provideHttpClient(), provideHttpClientTesting()],
      });
      api = TestBed.inject(PreferencesApi);
      http = TestBed.inject(HttpTestingController);
    });
    afterEach(() => http.verify());

    it('reads the preferences of the account', async () => {
      const done = api.get();
      const request = http.expectOne(URL);
      expect(request.request.method).toBe('GET');
      request.flush({
        version: 2,
        updatedAt: '2026-10-31T12:00:00Z',
        home: [{ id: 'tv', enabled: true }],
      });
      expect(await done).toEqual({
        version: 2,
        updatedAt: '2026-10-31T12:00:00Z',
        home: [{ id: 'tv', enabled: true }],
      });
    });

    it('reads the install hint answers of the account from its own route, dropping anything that is not the expected shape', async () => {
      const done = api.getInstallHint();
      const request = http.expectOne(HINT_URL);
      expect(request.request.method).toBe('GET');
      request.flush({
        root: { installed: true, never: true, dismissedAt: 5, extra: 'x' },
        tv: { never: 'sim', dismissedAt: 'ontem' },
        treino: 'texto',
      });
      expect(await done).toEqual({
        root: { dismissedAt: 5, never: true },
        tv: { dismissedAt: undefined, never: undefined },
      });
    });

    it('an account that never answered reads an empty object, and a body that is not an object fails', async () => {
      const empty = api.getInstallHint();
      http.expectOne(HINT_URL).flush({});
      expect(await empty).toEqual({});

      const bad = api.getInstallHint();
      http.expectOne(HINT_URL).flush([1, 2]);
      await expect(bad).rejects.toThrow();
    });

    it('does not touch the preferences route to read the install hint', async () => {
      const done = api.get();
      http.expectOne(URL).flush({ version: 0, updatedAt: null, home: null });
      expect(await done).toEqual({ version: 0, updatedAt: null, home: null });
    });

    it('saves the install hint answer on its own route, without version or home', async () => {
      const done = api.saveInstallHint({ root: { never: true } });
      const request = http.expectOne(HINT_URL);
      expect(request.request.method).toBe('PUT');
      expect(request.request.body).toEqual({ scopes: { root: { never: true } } });
      request.flush({ root: { never: true }, tv: { dismissedAt: 9 } });
      expect(await done).toEqual({
        root: { never: true, dismissedAt: undefined },
        tv: { dismissedAt: 9, never: undefined },
      });
    });

    it('fails the install hint save on a refusal, so the caller can keep the answer local', async () => {
      const done = api.saveInstallHint({ root: { never: true } });
      http.expectOne(HINT_URL).flush({ title: 'x' }, { status: 403, statusText: 'Forbidden' });
      await expect(done).rejects.toBeDefined();
    });

    it('rejects an answer that does not look like preferences', async () => {
      const done = api.get();
      http.expectOne(URL).flush({ outra: 'coisa' });
      await expect(done).rejects.toThrow();
    });

    it('saves the whole list over the version it read, sending only id and visibility', async () => {
      const done = api.save(2, [{ id: 'tv', enabled: false }]);
      const request = http.expectOne(URL);
      expect(request.request.method).toBe('PUT');
      expect(request.request.body).toEqual({
        baseVersion: 2,
        home: [{ id: 'tv', enabled: false }],
      });
      request.flush({ version: 3, updatedAt: null, home: [{ id: 'tv', enabled: false }] });
      expect(await done).toEqual({
        saved: true,
        current: { version: 3, updatedAt: null, home: [{ id: 'tv', enabled: false }] },
      });
    });

    it('sends a null list to go back to the default', async () => {
      const done = api.save(1, null);
      const request = http.expectOne(URL);
      expect(request.request.body).toEqual({ baseVersion: 1, home: null });
      request.flush({ version: 2, updatedAt: null, home: null });
      expect((await done).saved).toBe(true);
    });

    it('turns a 409 into "not saved" carrying the account as it is now', async () => {
      const done = api.save(1, [{ id: 'tv', enabled: true }]);
      http.expectOne(URL).flush(
        {
          version: 4,
          updatedAt: '2026-10-31T13:00:00Z',
          home: [{ id: 'training', enabled: true }],
        },
        { status: 409, statusText: 'Conflict' },
      );
      expect(await done).toEqual({
        saved: false,
        current: {
          version: 4,
          updatedAt: '2026-10-31T13:00:00Z',
          home: [{ id: 'training', enabled: true }],
        },
      });
    });

    it.each([400, 401, 403, 429, 500])(
      'throws on a %s (only a version mismatch is a normal outcome)',
      async (status) => {
        const done = api.save(1, [{ id: 'tv', enabled: true }]);
        http.expectOne(URL).flush({ title: 'x' }, { status, statusText: 'Erro' });
        await expect(done).rejects.toBeDefined();
      },
    );

    it('throws on a 409 whose body is not preferences', async () => {
      const done = api.save(1, [{ id: 'tv', enabled: true }]);
      http.expectOne(URL).flush({ title: 'em andamento' }, { status: 409, statusText: 'Conflict' });
      await expect(done).rejects.toBeDefined();
    });

    it('strips extra fields from every entry and keeps the order of the list', async () => {
      const home = [
        { id: 'training', enabled: true, label: 'x' },
        { id: 'tv', enabled: false, position: 9 },
      ];
      const done = api.save(5, home);
      const request = http.expectOne(URL);
      expect(request.request.body).toStrictEqual({
        baseVersion: 5,
        home: [
          { id: 'training', enabled: true },
          { id: 'tv', enabled: false },
        ],
      });
      request.flush({ version: 6, updatedAt: null, home: [] });
      await done;
    });

    it('sends an empty list as a list, not as the default', async () => {
      const done = api.save(3, []);
      const request = http.expectOne(URL);
      expect(request.request.body).toStrictEqual({ baseVersion: 3, home: [] });
      request.flush({ version: 4, updatedAt: null, home: [] });
      await done;
    });

    it('rejects a successful save whose body is not preferences', async () => {
      const done = api.save(1, null);
      http.expectOne(URL).flush({ outra: 'coisa' });
      await expect(done).rejects.toThrow();
    });

    it('passes along the soon modules released for every account', async () => {
      const body = { version: 1, updatedAt: null, home: null, soonModules: ['health'] };
      const done = api.get();
      http.expectOne(URL).flush(body);
      expect(await done).toEqual(body);
    });

    it.each([
      ['an empty body', null],
      ['a version that is not a number', { version: '1', home: null }],
      ['a missing home', { version: 1 }],
      ['a home that is not a list', { version: 1, home: {} }],
    ])('rejects preferences with %s', async (_case, body) => {
      const done = api.get();
      http.expectOne(URL).flush(body);
      await expect(done).rejects.toThrow();
    });

    it('hands the HTTP failure of a read to the caller', async () => {
      const done = api.get();
      http.expectOne(URL).flush({ title: 'x' }, { status: 503, statusText: 'Unavailable' });
      await expect(done).rejects.toMatchObject({ status: 503 });
    });

    it('hands the HTTP failure of an install hint read to the caller', async () => {
      const done = api.getInstallHint();
      http.expectOne(HINT_URL).flush({ title: 'x' }, { status: 503, statusText: 'Unavailable' });
      await expect(done).rejects.toMatchObject({ status: 503 });
    });

    it('drops the apps whose install hint answer is not an object', async () => {
      const done = api.getInstallHint();
      http.expectOne(HINT_URL).flush({ root: null, tv: 3, treino: { never: true } });
      expect(await done).toStrictEqual({ treino: { dismissedAt: undefined, never: true } });
    });

    it.each([
      ['empty', null],
      ['a list', [1]],
      ['a number', 7],
    ])('reads no answers when the body of an install hint save is %s', async (_case, body) => {
      const done = api.saveInstallHint({ root: { never: true } });
      http.expectOne(HINT_URL).flush(body);
      expect(await done).toEqual({});
    });
  });

  it('fails like an offline call when the screen has no HTTP client, so the app keeps the local copy', async () => {
    TestBed.configureTestingModule({ providers: [{ provide: HttpClient, useValue: null }] });
    const api = TestBed.inject(PreferencesApi);
    const offline = 'Sem cliente HTTP.';
    await expect(api.get()).rejects.toThrow(offline);
    await expect(api.save(0, null)).rejects.toThrow(offline);
    await expect(api.saveInstallHint({ root: { never: true } })).rejects.toThrow(offline);
    await expect(api.getInstallHint()).rejects.toThrow(offline);
  });
});
