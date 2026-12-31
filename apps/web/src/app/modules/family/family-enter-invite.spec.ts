import {
  HttpErrorResponse,
  HttpHeaders,
  provideHttpClient,
  withInterceptors,
} from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { Component, EnvironmentInjector, createEnvironmentInjector } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { IDEMPOTENCY_HEADER } from '../../core/api/idempotency';
import { APP_CONFIG } from '../../core/config/app-config';
import { UnsavedWork, unsavedWorkInterceptor } from '../../core/pwa/unsaved-work';
import { FamilyEnterInvite } from './family-enter-invite';
import type { OldThing } from './family-enter-links';

@Component({ template: '' })
class Blank {}

const INVITES = `${APP_CONFIG.apiBase}/v1/identity/household/invites`;
const PATH = '/convite?m=familia';
const LINK = { path: PATH, secret: 'first-secret', about: null };

describe('FamilyEnterInvite', () => {
  let invite: FamilyEnterInvite;
  let http: HttpTestingController;
  let router: Router;
  let unsaved: UnsavedWork;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(withInterceptors([unsavedWorkInterceptor])),
        provideHttpClientTesting(),
        provideRouter([
          { path: 'redirected', redirectTo: 'inicio' },
          { path: 'refused', component: Blank, canActivate: [() => false] },
          { path: '**', component: Blank },
        ]),
      ],
    });
    invite = TestBed.inject(FamilyEnterInvite);
    http = TestBed.inject(HttpTestingController);
    router = TestBed.inject(Router);
    unsaved = TestBed.inject(UnsavedWork);
  });

  afterEach(() => http.verify());

  /** Starts an acceptance and hands over its request, still unanswered. */
  function send() {
    const done = invite.accept();
    const request = http.expectOne(`${INVITES}/accept`);
    return { done, request, key: request.request.headers.get(IDEMPOTENCY_HEADER) };
  }

  /** Fails one acceptance with a problem-details answer and returns the key it carried. */
  async function fail(status: number, kind = '') {
    const { done, request, key } = send();
    const rejected = expect(done).rejects.toMatchObject({ status });
    request.flush(
      { type: `https://uniover.test/problems/${kind}`, title: 'Refused' },
      { status, statusText: 'Error' },
    );
    await rejected;
    return key;
  }

  async function succeed() {
    const { done, request, key } = send();
    request.flush(null);
    await done;
    return key;
  }

  describe('holding the link', () => {
    it('gives it only to the address it came by', () => {
      expect(invite.read(PATH)).toBeNull();

      invite.keep(LINK);

      expect(invite.read(PATH)).toEqual(LINK);
      expect(invite.read('/compras/convite')).toBeNull();
    });

    it('previews with the secret of the link', async () => {
      invite.keep(LINK);

      const preview = invite.preview();
      const request = http.expectOne(`${INVITES}/preview`);
      expect(request.request.method).toBe('POST');
      expect(request.request.body).toEqual({ token: 'first-secret' });
      request.flush({ household: 'Lima' });

      await expect(preview).resolves.toEqual({ household: 'Lima' });
      expect(invite.read(PATH)).toEqual(LINK);
    });

    it('sends an older link by the route and body of its module', async () => {
      invite.keep(LINK);

      const thing = {
        url: '/api/old/accept',
        body: (secret: string) => ({ code: secret }),
      } as OldThing;

      const done = invite.acceptThing(thing);
      const request = http.expectOne('/api/old/accept');
      expect(request.request.body).toEqual({ code: 'first-secret' });
      request.flush(null);

      await done;
    });

    it.each([
      PATH,
      `${PATH}#top`,
      '/entrar',
      '/entrar/criar?next=%2Fconvite',
      '/recuperar-senha',
      '/boas-vindas?next=%2Fconvite',
    ])('keeps it on the way, at %s', async (url) => {
      invite.keep(LINK);

      await router.navigateByUrl(url);

      expect(invite.read(PATH)).toEqual(LINK);
      expect(unsaved.reasons()).toEqual(['secret']);
    });

    it.each(['/inicio', '/convite', '/convite?m=compras', '/boas-vindas/depois', '/redirected'])(
      'forgets it when the person leaves for %s',
      async (url) => {
        invite.keep(LINK);

        await router.navigateByUrl(url);

        expect(invite.read(PATH)).toBeNull();
        expect(unsaved.reasons()).toEqual([]);
      },
    );

    it('keeps it when the navigation away is refused', async () => {
      invite.keep(LINK);

      await router.navigateByUrl('/refused');

      expect(invite.read(PATH)).toEqual(LINK);
    });
  });

  describe('accepting', () => {
    beforeEach(() => invite.keep(LINK));

    it('sends the secret with an idempotency key', async () => {
      const { done, request, key } = send();

      expect(request.request.method).toBe('POST');
      expect(request.request.body).toEqual({ token: 'first-secret' });
      expect(request.request.headers).toBeInstanceOf(HttpHeaders);
      expect(key).toBeTruthy();
      request.flush(null);
      await done;
    });

    it.each([
      [500, ''],
      [503, ''],
      [408, ''],
      [425, ''],
      [429, ''],
      [409, 'idempotency-in-progress'],
    ])('repeats the key after a %i %s', async (status, kind) => {
      const first = await fail(status, kind);

      expect(await succeed()).toBe(first);
    });

    it('repeats the key when no answer came', async () => {
      const { done, request, key } = send();
      const rejected = expect(done).rejects.toBeInstanceOf(HttpErrorResponse);
      request.error(new ProgressEvent('error'));
      await rejected;

      expect(await succeed()).toBe(key);
    });

    it.each([
      [400, ''],
      [403, 'forbidden'],
      [409, 'household-full'],
      [410, ''],
    ])('takes a new key after a final %i %s', async (status, kind) => {
      const first = await fail(status, kind);

      expect(await succeed()).not.toBe(first);
    });

    it('takes a new key for a new link', async () => {
      const first = await fail(503);

      invite.keep({ ...LINK, secret: 'second-secret' });
      const { done, request, key } = send();

      expect(key).not.toBe(first);
      expect(request.request.body).toEqual({ token: 'second-secret' });
      request.flush(null);
      await done;
    });
  });

  describe('unsaved work', () => {
    it.each([200, 500])(
      'counts the request until it is answered with %i, and holds the secret',
      async (status) => {
        invite.keep(LINK);
        const { done, request } = send();

        expect(unsaved.reasons()).toEqual(['request', 'secret']);

        const settled = done.catch(() => undefined);
        request.flush(null, { status, statusText: 'Answer' });
        await settled;

        expect(unsaved.reasons()).toEqual(['secret']);
        invite.forget();
        expect(unsaved.hasUnsaved()).toBe(false);
      },
    );

    it('stops holding when its owner is destroyed', () => {
      const owner = createEnvironmentInjector(
        [FamilyEnterInvite],
        TestBed.inject(EnvironmentInjector),
      );
      owner.get(FamilyEnterInvite).keep(LINK);
      expect(unsaved.reasons()).toEqual(['secret']);

      owner.destroy();

      expect(unsaved.reasons()).toEqual([]);
    });
  });
});
