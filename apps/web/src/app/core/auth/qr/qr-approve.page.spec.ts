import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { NavigationEnd, Router, provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { ApiProblem } from '../api-problem';
import { AuthApi } from '../auth-api';
import { AuthService } from '../auth.service';
import { QrApprovePage } from './qr-approve.page';

const CODE = 'AbC_123-xyz45678';
const OTHER_CODE = 'ZyX_987-cba87654';
const CHROME_WINDOWS =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';
const FIREFOX_LINUX = 'Mozilla/5.0 (X11; Linux x86_64; rv:132.0) Gecko/20100101 Firefox/132.0';

@Component({ template: '' })
class HomeStub {}

describe('QrApprovePage', () => {
  const api = { qrInfo: vi.fn(), qrApprove: vi.fn(), qrDeny: vi.fn() };
  const auth = { authorized: vi.fn() };

  const info = (overrides: Record<string, unknown> = {}) => ({
    userAgent: CHROME_WINDOWS,
    sameNetwork: true,
    expiresAt: '2026-10-24T12:02:00Z',
    verification: 'none',
    ...overrides,
  });

  beforeEach(() => {
    api.qrInfo.mockReset().mockResolvedValue(info());
    api.qrApprove.mockReset().mockResolvedValue(undefined);
    api.qrDeny.mockReset().mockResolvedValue(undefined);
    auth.authorized
      .mockReset()
      .mockImplementation((call: (token: string) => Promise<unknown>) => call('tok'));
    TestBed.configureTestingModule({
      providers: [
        provideRouter([
          { path: 'entrar/qr', component: QrApprovePage },
          { path: 'inicio', component: HomeStub },
        ]),
        { provide: AuthApi, useValue: api },
        { provide: AuthService, useValue: auth },
      ],
    });
  });

  async function render(url = `/entrar/qr?codigo=${CODE}`) {
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl(url);
    await harness.fixture.whenStable();
    harness.fixture.detectChanges();
    const el = harness.routeNativeElement as HTMLElement;
    const settle = async () => {
      await harness.fixture.whenStable();
      harness.fixture.detectChanges();
    };
    /** Outro link entregue à tela já aberta: só a consulta do endereço muda. */
    const open = async (next: string) => {
      await harness.navigateByUrl(next);
      await settle();
    };
    return { el, settle, open };
  }

  const text = (el: HTMLElement) => el.textContent?.replace(/\s+/g, ' ').trim() ?? '';
  const button = (el: HTMLElement, label: string) =>
    [...el.querySelectorAll<HTMLButtonElement>('button')].find((b) => text(b) === label)!;

  it('shows what is known about the computer in short wording, one title and two lines, and asks for the confirmation', async () => {
    const { el } = await render();

    expect(api.qrInfo).toHaveBeenCalledWith('tok', CODE);
    expect(el.querySelectorAll('h1')).toHaveLength(1);
    expect(el.querySelector('h1')?.textContent).toBe('Entrar no PC?');
    expect(text(el)).toContain('Chrome no Windows');
    expect(text(el)).toContain('Mesma rede');
    expect(el.querySelector('.device-label')?.textContent).toBe('Computador');
    expect(el.querySelector('.network-label')?.textContent).toBe('Rede');
    expect(text(el)).toContain('Só confirme se você abriu o QR.');
    expect(button(el, 'Confirmar')).toBeTruthy();
    expect(button(el, 'Cancelar')).toBeTruthy();
    // Sessão recente: nenhuma senha a pedir.
    expect(el.querySelector('input[type="password"]')).toBeNull();
  });

  it('warns when the computer is on another network and names an unknown agent plainly', async () => {
    api.qrInfo.mockResolvedValue(info({ sameNetwork: false, userAgent: null }));
    const { el } = await render();

    expect(text(el)).toContain('Outra rede');
    expect(text(el)).toContain('Computador desconhecido');
    expect(el.querySelector('li.warn')).not.toBeNull();
  });

  it('confirms, and the call goes through the authorized helper (which opens the passkey dialog when asked)', async () => {
    const { el, settle } = await render();

    button(el, 'Confirmar').click();
    await settle();

    expect(api.qrApprove).toHaveBeenCalledWith('tok', CODE, null);
    expect(auth.authorized).toHaveBeenLastCalledWith(expect.any(Function));
    expect(text(el)).toContain('Computador Liberado');
    expect(text(el)).toContain('Falta só confirmar no computador.');
  });

  it('cancels with the deny call and says the computer did not get in', async () => {
    const { el, settle } = await render();

    button(el, 'Cancelar').click();
    await settle();

    expect(api.qrDeny).toHaveBeenCalledWith('tok', CODE);
    expect(api.qrApprove).not.toHaveBeenCalled();
    expect(text(el)).toContain('Entrada Cancelada');
  });

  it('asks for the password when the session is old, refuses an empty one, and sends the typed one', async () => {
    api.qrInfo.mockResolvedValue(info({ verification: 'password' }));
    const { el, settle } = await render();
    const input = () => el.querySelector<HTMLInputElement>('#qr-password')!;

    button(el, 'Confirmar').click();
    await settle();
    expect(api.qrApprove).not.toHaveBeenCalled();
    expect(text(el)).toContain('Informe a sua senha.');

    input().value = 'minha-senha';
    input().dispatchEvent(new Event('input'));
    button(el, 'Confirmar').click();
    await settle();

    expect(api.qrApprove).toHaveBeenCalledWith('tok', CODE, 'minha-senha');
    expect(text(el)).toContain('Computador Liberado');
  });

  it('shows a wrong password under the field, clears it and lets the person try again', async () => {
    api.qrInfo.mockResolvedValue(info({ verification: 'password' }));
    api.qrApprove.mockRejectedValueOnce(
      new ApiProblem(403, 'invalid-password', 'Senha incorreta.'),
    );
    const { el, settle } = await render();
    const input = () => el.querySelector<HTMLInputElement>('#qr-password')!;

    input().value = 'errada';
    input().dispatchEvent(new Event('input'));
    // O navegador desenha o que a pessoa digitou antes do toque no botão; sem isso o campo nunca "teve" a senha errada.
    await settle();
    button(el, 'Confirmar').click();
    await settle();

    expect(text(el)).toContain('Senha incorreta.');
    expect(input().value).toBe('');
    expect(el.querySelector('h1')?.textContent).toBe('Entrar no PC?');
  });

  it('reads the requirements again when the session got old between opening and confirming', async () => {
    api.qrApprove.mockRejectedValueOnce(new ApiProblem(403, 'qr-reauth-required', 'x'));
    const { el, settle } = await render();
    api.qrInfo.mockResolvedValue(info({ verification: 'password' }));

    button(el, 'Confirmar').click();
    await settle();

    expect(api.qrInfo).toHaveBeenCalledTimes(2);
    expect(el.querySelector('#qr-password')).not.toBeNull();
  });

  it('stays on the screen, with the button, when the passkey confirmation was cancelled', async () => {
    api.qrApprove.mockRejectedValueOnce(
      new ApiProblem(403, 'step-up-required', 'x', 'step_up_required', 'identity.qr-login-approve'),
    );
    const { el, settle } = await render();

    button(el, 'Confirmar').click();
    await settle();

    expect(el.querySelector('[role="alert"]')).toBeNull();
    expect(button(el, 'Confirmar').disabled).toBe(false);
  });

  it.each([
    ['no code in the link', '/entrar/qr', null],
    [
      'a code the server no longer knows',
      `/entrar/qr?codigo=${CODE}`,
      new ApiProblem(410, 'qr-invalid', 'x'),
    ],
    ['a code the server calls malformed', `/entrar/qr?codigo=x`, new ApiProblem(400, '', 'x')],
  ])('says the QR is no longer valid for %s', async (_label, url, failure) => {
    if (failure) api.qrInfo.mockRejectedValue(failure);
    const { el } = await render(url);

    expect(el.querySelector('h1')?.textContent).toBe('QR Vencido');
    expect(text(el)).toContain('Peça outro na tela do computador.');
    expect(el.querySelector('button')).toBeNull();
  });

  it('says so when the QR could not be read at all (no connection)', async () => {
    api.qrInfo.mockRejectedValue(new ApiProblem(0, 'network', 'x'));
    const { el } = await render();

    expect(el.querySelector('h1')?.textContent).toBe('Sem Conexão');
    expect(el.querySelector('[role="alert"]')).not.toBeNull();
  });

  it('says the QR expired when confirming a request that just expired', async () => {
    api.qrApprove.mockRejectedValueOnce(new ApiProblem(410, 'qr-invalid', 'x'));
    const { el, settle } = await render();

    button(el, 'Confirmar').click();
    await settle();

    expect(el.querySelector('h1')?.textContent).toBe('QR Vencido');
  });

  it('holds the shape of the confirmation as a busy skeleton until the computer is known', async () => {
    let finish: (value: ReturnType<typeof info>) => void = () => undefined;
    api.qrInfo.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl(`/entrar/qr?codigo=${CODE}`);
    harness.fixture.detectChanges();
    const el = harness.routeNativeElement as HTMLElement;

    // O título já é o da tela de verdade; o corpo é só a forma (duas linhas, o aviso e os dois botões).
    expect(el.querySelector('h1')?.textContent).toBe('Entrar no PC?');
    expect(el.querySelector('app-loading-frame[aria-busy="true"]')).not.toBeNull();
    expect(el.querySelectorAll('.ui-skeleton').length).toBeGreaterThan(4);
    expect(el.querySelector('.shape')?.getAttribute('aria-hidden')).toBe('true');
    expect(button(el, 'Confirmar')).toBeUndefined();

    finish(info());
    await harness.fixture.whenStable();
    harness.fixture.detectChanges();
    expect(el.querySelector('[aria-busy="true"]')).toBeNull();
    expect(el.querySelector('.ui-skeleton')).toBeNull();
    expect(button(el, 'Confirmar')).toBeTruthy();
  });

  describe('when another QR link reaches the open screen', () => {
    const OTHER_URL = `/entrar/qr?codigo=${OTHER_CODE}`;
    const title = (el: HTMLElement) => el.querySelector('h1')?.textContent;
    const deferred = <T>() => {
      let resolve!: (value: T) => void;
      let reject!: (reason: unknown) => void;
      const promise = new Promise<T>((yes, no) => {
        resolve = yes;
        reject = no;
      });
      return { promise, resolve, reject };
    };
    /** Cada código com o seu computador: o primeiro é um Chrome no Windows, o outro um Firefox no Linux. */
    const answerByCode = () =>
      api.qrInfo.mockImplementation((_token: string, code: string) =>
        Promise.resolve(info(code === OTHER_CODE ? { userAgent: FIREFOX_LINUX } : {})),
      );

    it('a second QR link on the open screen loads the new code', async () => {
      api.qrInfo.mockRejectedValueOnce(new ApiProblem(410, 'qr-invalid', 'x'));
      const { el, settle, open } = await render();
      expect(title(el)).toBe('QR Vencido');

      await open(OTHER_URL);

      expect(api.qrInfo).toHaveBeenLastCalledWith('tok', OTHER_CODE);
      expect(title(el)).toBe('Entrar no PC?');
      button(el, 'Confirmar').click();
      await settle();
      expect(api.qrApprove).toHaveBeenCalledExactlyOnceWith('tok', OTHER_CODE, null);
    });

    it.each([
      ['approved', 'Confirmar', 'Computador Liberado'],
      ['denied', 'Cancelar', 'Entrada Cancelada'],
    ])('asks again for the new code after the first one was %s', async (_label, action, result) => {
      answerByCode();
      const { el, settle, open } = await render();
      button(el, action).click();
      await settle();
      expect(title(el)).toBe(result);

      await open(OTHER_URL);

      expect(title(el)).toBe('Entrar no PC?');
      expect(text(el)).toContain('Firefox no Linux');
    });

    it('starts the new code with an empty password and no message from the previous one', async () => {
      api.qrInfo.mockResolvedValue(info({ verification: 'password' }));
      api.qrApprove.mockRejectedValueOnce(new ApiProblem(429, 'locked', 'x'));
      const { el, settle, open } = await render();
      const input = () => el.querySelector<HTMLInputElement>('#qr-password')!;
      input().value = 'minha-senha';
      input().dispatchEvent(new Event('input'));
      input().dispatchEvent(new Event('blur'));
      await settle();
      button(el, 'Confirmar').click();
      await settle();
      expect(el.querySelector('[role="alert"]')).not.toBeNull();

      await open(OTHER_URL);

      expect(api.qrInfo).toHaveBeenLastCalledWith('tok', OTHER_CODE);
      expect(input().value).toBe('');
      expect(el.querySelector('[role="alert"]')).toBeNull();
      expect(text(el)).not.toContain('Informe a sua senha.');
    });

    it('ignores the details of the previous code when they arrive late', async () => {
      const first = deferred<ReturnType<typeof info>>();
      answerByCode();
      api.qrInfo.mockReturnValueOnce(first.promise);
      const harness = await RouterTestingHarness.create();
      await harness.navigateByUrl(`/entrar/qr?codigo=${CODE}`);
      const el = harness.routeNativeElement as HTMLElement;
      await harness.navigateByUrl(OTHER_URL);
      await harness.fixture.whenStable();
      expect(text(el)).toContain('Firefox no Linux');

      first.resolve(info());
      await harness.fixture.whenStable();
      harness.fixture.detectChanges();

      expect(text(el)).toContain('Firefox no Linux');
      expect(text(el)).not.toContain('Chrome no Windows');
    });

    it.each([
      ['Confirmar', 'success', null],
      ['Confirmar', 'an expired code', new ApiProblem(410, 'qr-invalid', 'x')],
      ['Confirmar', 'an old session', new ApiProblem(403, 'qr-reauth-required', 'x')],
      ['Cancelar', 'success', null],
      ['Cancelar', 'no connection', new ApiProblem(0, 'network', 'x')],
    ])(
      'ignores the late answer to %s on the previous code (%s)',
      async (action, _label, failure) => {
        const late = deferred<void>();
        answerByCode();
        (action === 'Confirmar' ? api.qrApprove : api.qrDeny).mockReturnValueOnce(late.promise);
        const { el, settle, open } = await render();
        button(el, action).click();

        await open(OTHER_URL);
        expect(button(el, 'Confirmar').disabled).toBe(false);
        if (failure) late.reject(failure);
        else late.resolve();
        await settle();

        expect(title(el)).toBe('Entrar no PC?');
        expect(text(el)).toContain('Firefox no Linux');
        expect(el.querySelector('[role="alert"]')).toBeNull();
        expect(api.qrInfo).toHaveBeenCalledTimes(2);
      },
    );

    it('only sends an approval for the code whose details are on the screen', async () => {
      const passkey = deferred<void>();
      answerByCode();
      const { el, settle, open } = await render();
      // A confirmação do primeiro código ainda espera (sessão a renovar ou passkey) quando chega o outro link.
      auth.authorized.mockImplementationOnce(async (call: (token: string) => Promise<unknown>) => {
        await passkey.promise;
        return call('tok');
      });
      button(el, 'Confirmar').click();
      await open(OTHER_URL);
      expect(text(el)).toContain('Firefox no Linux');

      passkey.resolve();
      await settle();
      expect(api.qrApprove).not.toHaveBeenCalled();
      expect(title(el)).toBe('Entrar no PC?');

      button(el, 'Confirmar').click();
      await settle();
      expect(api.qrApprove).toHaveBeenCalledExactlyOnceWith('tok', OTHER_CODE, null);
      expect(title(el)).toBe('Computador Liberado');
    });

    it('sends no approval after the person left the screen', async () => {
      const passkey = deferred<void>();
      const { el, settle, open } = await render();
      auth.authorized.mockImplementationOnce(async (call: (token: string) => Promise<unknown>) => {
        await passkey.promise;
        return call('tok');
      });
      button(el, 'Confirmar').click();
      await open('/inicio');

      passkey.resolve();
      await settle();

      expect(api.qrApprove).not.toHaveBeenCalled();
    });

    it.each(['Confirmar', 'Cancelar'])(
      'does not take %s pressed on the previous details as an answer for the new code',
      async (action) => {
        answerByCode();
        const { el, settle, open } = await render();
        const previous = button(el, action);
        // O endereço já é o do outro código, mas a tela ainda não foi redesenhada.
        const events = TestBed.inject(Router).events.subscribe((event) => {
          if (event instanceof NavigationEnd) previous.click();
        });

        await open(OTHER_URL);
        events.unsubscribe();
        await settle();

        expect(api.qrApprove).not.toHaveBeenCalled();
        expect(api.qrDeny).not.toHaveBeenCalled();
        expect(text(el)).toContain('Firefox no Linux');
      },
    );

    it.each([
      ['the same code again', `/entrar/qr?codigo=${CODE}&origem=camera`],
      ['an address without a code', '/entrar/qr'],
    ])('changes nothing for %s', async (_label, url) => {
      const { el, settle, open } = await render();
      button(el, 'Confirmar').click();
      await settle();

      await open(url);

      expect(title(el)).toBe('Computador Liberado');
      expect(api.qrInfo).toHaveBeenCalledTimes(1);
    });
  });

  it('speaks of the new app, not of a computer, when the sheet of the old app brought the code', async () => {
    const harness = await RouterTestingHarness.create();
    await TestBed.inject(Router).navigate(['/entrar/qr'], {
      queryParams: { codigo: CODE },
      state: { newApp: true },
    });
    const el = harness.fixture.nativeElement as HTMLElement;
    const settle = async () => {
      await harness.fixture.whenStable();
      harness.fixture.detectChanges();
    };
    await settle();
    expect(el.querySelector('h1')?.textContent).toBe('Entrar no app novo?');
    expect(text(el)).toContain('Só confirme se o código é do seu app novo.');
    expect(text(el)).not.toMatch(/\bPC\b|QR|omputador /);
    button(el, 'Confirmar').click();
    await settle();
    expect(el.querySelector('h1')?.textContent).toBe('App Novo Liberado');
    expect(text(el)).toContain('Depois remova este.');
  });

  it('keeps speaking of the computer for a link that only looks like it', async () => {
    const { el } = await render(`/entrar/qr?codigo=${CODE}&newApp=true`);
    expect(el.querySelector('h1')?.textContent).toBe('Entrar no PC?');
  });
});
