import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { Blank, problem, setupAuthService } from './auth.service.harness';

describe('AuthService', () => {
  const { api, page, service } = setupAuthService();

  describe('a refused retry of a session that could not be confirmed', () => {
    /** The server does not confirm the session on arrival; the next answer is a refusal. */
    async function arriveUnconfirmed() {
      api.refresh.mockRejectedValueOnce(problem(503)).mockRejectedValue(problem(401));
      await service().init();
      expect(service().status()).toBe('pending');
      return TestBed.inject(Router);
    }

    async function retryIsRefused() {
      await vi.advanceTimersByTimeAsync(30_000);
      expect(api.refresh).toHaveBeenCalledTimes(2);
      expect(service().status()).toBe('anonymous');
    }

    it('a refused retry does not take a visitor away from the invitation screen', async () => {
      const router = await arriveUnconfirmed();
      await router.navigateByUrl('/convite');
      await retryIsRefused();
      expect(router.url).toBe('/convite');
    });

    it.each([
      '/recuperar-senha',
      '/redefinir-senha',
      '/conectar',
      '/conectar?tenho=1',
      '/conhecer',
      '/instalar',
    ])('keeps the visitor on %s', async (url) => {
      const router = await arriveUnconfirmed();
      await router.navigateByUrl(url);
      await retryIsRefused();
      expect(router.url).toBe(url);
    });

    it('still goes to sign-in from a screen that needs a session', async () => {
      const router = await arriveUnconfirmed();
      await router.navigateByUrl('/tv?codigo=BCDF-2345');
      await retryIsRefused();
      expect(router.url).toBe('/entrar?next=%2Ftv%3Fcodigo%3DBCDF-2345');
    });

    it('does not cancel the opening of a public screen that is still downloading', async () => {
      let arrive!: (screen: typeof Blank) => void;
      page.slowScreen = new Promise((resolve) => (arrive = resolve));
      const router = await arriveUnconfirmed();
      const opening = router.navigateByUrl('/convite/lento#segredo');
      await retryIsRefused();
      arrive(Blank);
      expect(await opening).toBe(true);
      expect(router.url).toBe('/convite/lento#segredo');
    });

    it('goes to sign-in when a screen that needs a session is opening from a public one', async () => {
      page.slowScreen = new Promise(() => undefined);
      const router = await arriveUnconfirmed();
      await router.navigateByUrl('/conectar');
      void router.navigateByUrl('/lenta');
      await retryIsRefused();
      expect(router.url).toBe('/entrar?next=%2Flenta');
    });

    it('never carries the fragment of a link to the sign-in address', async () => {
      page.slowScreen = new Promise(() => undefined);
      const router = await arriveUnconfirmed();
      void router.navigateByUrl('/compras/convite#segredo');
      await retryIsRefused();
      expect(router.url).toMatch(/^\/entrar/);
      expect(router.url).not.toContain('segredo');
    });
  });
});
