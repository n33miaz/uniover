import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { SessionState } from '../session/session-state';
import { ApiProblem, networkProblem } from './api-problem';
import { AuthService } from './auth.service';
import { QR_PANEL_CONFIG } from './qr/qr-login-panel';
import {
  api,
  createHarness,
  harness,
  media,
  notice,
  openPage,
  render,
  setupLoginPage,
  text,
} from './login.page.harness';

describe('LoginPage', () => {
  setupLoginPage();

  describe('after leaving with no connection', () => {
    const WARNING =
      'Você saiu, mas o servidor ainda não confirmou. O app termina a saída quando a internet voltar.';
    /** O título e a explicação do aviso, como quem lê a tela. */
    const warning = (el: HTMLElement) =>
      [text(el, '.messages .heading'), text(el, '.messages .detail')].join(' ');

    /** Entra, sai sem rede a partir de uma tela do app e cai aqui. */
    async function leaveOffline() {
      api.login.mockResolvedValue({ accessToken: 't', expiresIn: 600 });
      await createHarness();
      await harness.navigateByUrl('/tv');
      await TestBed.inject(AuthService).login('a@b.c', 'x');
      api.logout.mockRejectedValueOnce(networkProblem());
      await TestBed.inject(AuthService).logout();
      await harness.fixture.whenStable();
      harness.fixture.detectChanges();
      return harness.routeNativeElement as HTMLElement;
    }

    it('says the sign-out was not confirmed by the server after leaving the profile offline', async () => {
      const el = await leaveOffline();
      expect(TestBed.inject(Router).url).toBe('/entrar');
      expect(warning(el)).toBe(WARNING);
      expect(notice(el)?.getAttribute('data-tone')).toBe('warn');
    });

    it('stays on this page when the app opens again, and the warning goes once the server confirms', async () => {
      await leaveOffline();
      openPage();
      api.refresh.mockResolvedValue({ accessToken: 'only-to-leave', expiresIn: 600 });
      let confirm!: () => void;
      api.logout.mockReturnValueOnce(new Promise<void>((resolve) => (confirm = resolve)));

      const el = await render('/entrar?next=%2Ftv');
      await vi.waitFor(() => expect(api.logout).toHaveBeenLastCalledWith('only-to-leave'));
      harness.fixture.detectChanges();
      expect(warning(el)).toBe(WARNING);

      confirm();
      await vi.waitFor(() => {
        harness.fixture.detectChanges();
        expect(text(el)).toBe('');
      });
      expect(TestBed.inject(Router).url).toBe('/entrar?next=%2Ftv');
    });

    it('signs in by QR after the old session is ended, on a device whose sign-out was pending', async () => {
      await leaveOffline();
      openPage();
      const config = TestBed.inject(QR_PANEL_CONFIG);
      openPage();
      TestBed.overrideProvider(QR_PANEL_CONFIG, { useValue: { ...config, pollMs: 1 } });
      vi.stubGlobal('matchMedia', () => media(true));
      const asked: string[] = [];
      // As in the API: while the old session is alive, the QR is refused.
      let alive = true;
      let connected = false;
      api.refresh.mockImplementation(async () => {
        if (!connected) throw networkProblem();
        asked.push('refresh');
        return { accessToken: 'only-to-leave', expiresIn: 600 };
      });
      api.logout.mockImplementation(async () => {
        asked.push('logout');
        alive = false;
      });
      Object.assign(api, {
        qrStart: async () => ({ code: 'CODE', pollSecret: 's', expiresAt: '', expiresIn: 120 }),
        qrPoll: async () => ({
          status: 'approved',
          account: { displayName: 'Ana', email: 'ana@exemplo.com' },
        }),
        qrConfirm: async () => {
          asked.push('qr');
          if (alive) throw new ApiProblem(409, 'qr-session-open', 'x');
          return { status: 'approved', accessToken: 'jwt-qr', expiresIn: 600 };
        },
      });
      try {
        const el = await render('/entrar?next=%2Ftv');
        const confirm = await vi.waitFor(() => {
          harness.fixture.detectChanges();
          const button = el.querySelector<HTMLButtonElement>('app-qr-login button.primary');
          expect(button).not.toBeNull();
          return button!;
        });
        expect(asked).toEqual([]);

        connected = true;
        confirm.click();
        await vi.waitFor(() => expect(TestBed.inject(Router).url).toBe('/tv'));
        expect(asked).toEqual(['refresh', 'logout', 'qr']);
        expect(TestBed.inject(SessionState).bearer()).toBe('jwt-qr');
      } finally {
        for (const name of ['qrStart', 'qrPoll', 'qrConfirm']) Reflect.deleteProperty(api, name);
      }
    });
  });
});
