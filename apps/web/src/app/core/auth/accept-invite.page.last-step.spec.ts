import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import {
  APP_HANDOVER_ENV,
  APP_HANDOVER_NAVIGATE,
} from '../native/app-handover/app-handover.service';
import { InstallEnvInput } from '../pwa/install-env';
import { ANDROID_GUIDE } from '../pwa/install-guides';
import { INSTALL_ENV } from '../pwa/install-hint.service';
import { ApiProblem } from './api-problem';
import { AuthApi } from './auth-api';
import { AuthService } from './auth.service';
import { AcceptInvitePage, WELCOME_MS } from './accept-invite.page';

@Component({ template: '' })
class Blank {}

/** Segredo de teste no formato real (base64url de 32 bytes). */
const SECRET = 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-AbCde';

describe('AcceptInvitePage', () => {
  const api = { acceptInvite: vi.fn(), me: vi.fn(), refresh: vi.fn() };
  let harness: RouterTestingHarness;

  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    api.acceptInvite.mockReset();
    api.refresh.mockReset().mockRejectedValue(new ApiProblem(401, '', 'x'));
    api.me
      .mockReset()
      .mockResolvedValue({ id: '1', email: 'ana@exemplo.com', displayName: 'Ana', role: 'guest' });
    TestBed.configureTestingModule({
      providers: [
        provideRouter([
          { path: 'convite', component: AcceptInvitePage },
          { path: 'entrar', component: Blank },
          { path: 'tv', component: Blank },
          { path: 'conectar', component: Blank },
          // A Início é de toda conta, a do convidado também: sem guarda de papel, a rota `''` nunca redireciona a si mesma.
          { path: '', component: Blank },
        ]),
        { provide: AuthApi, useValue: api },
      ],
    });
  });

  afterEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    vi.useRealTimers();
  });

  async function render(url = `/convite#${SECRET}`) {
    // O app confirma a sessão na partida (inicializador); aqui ela acaba anônima, como para quem abre o link sem entrar.
    await TestBed.inject(AuthService).init();
    harness = await RouterTestingHarness.create();
    await harness.navigateByUrl(url);
    harness.fixture.detectChanges();
    await harness.fixture.whenStable();
    harness.fixture.detectChanges();
    return harness.routeNativeElement as HTMLElement;
  }

  const field = (el: HTMLElement, id: string) => el.querySelector<HTMLInputElement>(`#${id}`)!;
  const type = (el: HTMLElement, id: string, value: string) => {
    const input = field(el, id);
    input.value = value;
    input.dispatchEvent(new Event('input'));
    harness.fixture.detectChanges();
  };
  const submitForm = async (el: HTMLElement) => {
    el.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    await harness.fixture.whenStable();
    harness.fixture.detectChanges();
  };
  async function fillAndSubmit(
    el: HTMLElement,
    email = 'ana@exemplo.com',
    password = 'uma-senha-longa',
    confirmation = password,
  ) {
    type(el, 'invite-email', email);
    type(el, 'invite-password', password);
    type(el, 'invite-confirmation', confirmation);
    await submitForm(el);
  }
  const clean = (value: string | null | undefined) => value?.replace(/\s+/g, ' ').trim();
  const text = (el: HTMLElement, selector: string) =>
    clean(el.querySelector(selector)?.textContent);

  describe('last step', () => {
    const CHROME = 'AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0';
    const ANDROID: InstallEnvInput = {
      userAgent: `Mozilla/5.0 (Linux; Android 14; SM-S711B) ${CHROME} Mobile Safari/537.36`,
      uaPlatform: 'Android',
      platform: 'Linux armv81',
      maxTouchPoints: 5,
    };
    const IPHONE: InstallEnvInput = {
      userAgent:
        'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
      platform: 'iPhone',
      maxTouchPoints: 5,
    };
    const WINDOWS: InstallEnvInput = {
      userAgent: `Mozilla/5.0 (Windows NT 10.0; Win64; x64) ${CHROME} Safari/537.36`,
      uaPlatform: 'Windows',
      platform: 'Win32',
      maxTouchPoints: 0,
    };
    const DESKTOP_SITE: InstallEnvInput = {
      ...ANDROID,
      userAgent: `Mozilla/5.0 (X11; Linux x86_64) ${CHROME} Safari/537.36`,
      uaPlatform: 'Linux',
    };
    const open = vi.fn<(url: string) => void>();

    /** The device in the hands of the person; its session is still valid when the page loads again. */
    function on(env: InstallEnvInput) {
      open.mockReset();
      api.acceptInvite.mockResolvedValue({ accessToken: 't', expiresIn: 600 });
      TestBed.overrideProvider(INSTALL_ENV, { useValue: env });
      TestBed.overrideProvider(APP_HANDOVER_ENV, {
        useValue: { userAgent: env.userAgent, topLevel: true, automated: false },
      });
      TestBed.overrideProvider(APP_HANDOVER_NAVIGATE, { useValue: open });
    }
    async function finish(env: InstallEnvInput, link = `/convite#${SECRET}`) {
      on(env);
      const el = await render(link);
      await fillAndSubmit(el);
      return el;
    }
    /** The same, on a step that has something to read: it sets no timer to leave alone. */
    async function finishAndStay(env: InstallEnvInput, link?: string) {
      const timers = vi.spyOn(globalThis, 'setTimeout');
      const el = await finish(env, link);
      expect(timers.mock.calls.map(([, delay]) => delay)).not.toContain(WELCOME_MS);
      timers.mockRestore();
      expect(TestBed.inject(Router).url).toBe('/convite');
      return el;
    }
    /** What a reload finds: another page, with only what the tab kept. */
    async function reload(env: InstallEnvInput, url = '/convite') {
      const providers = [
        provideRouter([
          { path: 'convite', component: AcceptInvitePage },
          { path: 'entrar', component: Blank },
          { path: 'tv', component: Blank },
          { path: '', component: Blank },
        ]),
        { provide: AuthApi, useValue: api },
      ];
      TestBed.resetTestingModule();
      TestBed.configureTestingModule({ providers });
      on(env);
      return render(url);
    }
    const action = (el: HTMLElement, name: string) =>
      Array.from(el.querySelectorAll<HTMLElement>('button, a')).find(
        (item) => clean(item.textContent) === name,
      );
    const router = () => TestBed.inject(Router);

    it('Android: offers the file and the steps of the install page, and waits for the person', async () => {
      const el = await finishAndStay(ANDROID);
      expect(router().url).toBe('/convite');
      expect(text(el, 'h1')).toBe('Tudo pronto');
      const download = action(el, 'Baixar o app') as HTMLAnchorElement;
      expect(download.getAttribute('href')).toBe(ANDROID_GUIDE.download.url);
      expect(download.getAttribute('download')).toBe(ANDROID_GUIDE.download.file);
      expect(el.querySelectorAll('.primary')).toHaveLength(1);
      expect(download.classList).toContain('primary');
      expect(Array.from(el.querySelectorAll('ol li'), (li) => clean(li.textContent))).toEqual(
        ANDROID_GUIDE.steps.map((step) => step.text),
      );
      expect(el.textContent).toContain('entre com o mesmo e-mail');
      action(el, 'Usar no navegador')!.click();
      await vi.waitFor(() => expect(router().url).toBe('/'));
    });

    it('Android: opens the module of the invite in the app, with nothing of the account in the address', async () => {
      const el = await finish(ANDROID, `/convite?m=tv#${SECRET}`);
      action(el, 'Abrir o app')!.click();
      const [address] = open.mock.calls[0];
      expect(address).toMatch(/^intent:\/\/[^/]+\/tv#Intent;/);
      expect(decodeURIComponent(address)).toMatch(/\/convite\?sem-app=1;end$/);
      expect(address).not.toContain(SECRET);
      expect(decodeURIComponent(address)).not.toContain('ana@exemplo.com');
    });

    it('Android: an invite without a module opens the app where the person signs in', async () => {
      const el = await finish(ANDROID);
      action(el, 'Abrir o app')!.click();
      expect(open).toHaveBeenCalledExactlyOnceWith(
        expect.stringMatching(/^intent:\/\/[^/]+\/entrar#Intent;/),
      );
    });

    it('Android: without the app, comes back to the step, which says so', async () => {
      await finish(ANDROID, `/convite?m=tv#${SECRET}`);
      api.refresh.mockResolvedValue({ accessToken: 't', expiresIn: 600 });
      const el = await reload(ANDROID, '/convite?sem-app=1');
      expect(text(el, 'h1')).toBe('Tudo pronto');
      expect(text(el, '[role="status"] .advice')).toBe(
        'O app ainda não está neste aparelho. Baixe e instale primeiro.',
      );
      expect(action(el, 'Baixar o app')).toBeDefined();
      expect(router().url).toBe('/convite');
      action(el, 'Usar no navegador')!.click();
      await vi.waitFor(() => expect(router().url).toBe('/tv'));
    });

    it('Android: a browser that cannot open the app says where to find it', async () => {
      const el = await finish({
        ...ANDROID,
        uaPlatform: undefined,
        userAgent: 'Mozilla/5.0 (Android 14; Mobile; rv:127.0) Gecko/127.0 Firefox/127.0',
      });
      expect(action(el, 'Baixar o app')).toBeDefined();
      expect(action(el, 'Abrir o app')).toBeUndefined();
      expect(el.textContent).toContain('Depois, abra o UniOver na tela inicial.');
    });

    it('Android inside another app: shows the address to open in the browser, not a download that fails', async () => {
      const writeText = vi.fn<(text: string) => Promise<void>>().mockResolvedValueOnce();
      writeText.mockRejectedValueOnce(new Error('blocked'));
      Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
      const el = await finish({ ...ANDROID, userAgent: `${ANDROID.userAgent} Instagram 340.0` });
      expect(action(el, 'Baixar o app')).toBeUndefined();
      expect(action(el, 'Abrir o app')).toBeUndefined();
      expect(text(el, '.address')).toBe(`${location.host}/instalar`);
      action(el, 'Copiar Endereço')!.click();
      await vi.waitFor(() => {
        harness.fixture.detectChanges();
        expect(text(el, '.copied')).toBe('Endereço copiado.');
      });
      expect(writeText).toHaveBeenCalledWith(`${location.origin}/instalar`);
      action(el, 'Copiar Endereço')!.click();
      await vi.waitFor(() => {
        harness.fixture.detectChanges();
        expect(text(el, '.copied')).toBe('Não deu para copiar: digite o endereço no navegador.');
      });
      Reflect.deleteProperty(navigator, 'clipboard');
      action(el, 'Continuar aqui')!.click();
      await vi.waitFor(() => expect(router().url).toBe('/'));
    });

    it.each<[string, InstallEnvInput]>([
      ['iPhone', IPHONE],
      [
        'iPhone inside another app',
        {
          ...IPHONE,
          userAgent: IPHONE.userAgent.replace(/ Version.*/, ' Mobile/21F90 Instagram 340.0'),
        },
      ],
      [
        'iPad',
        {
          ...IPHONE,
          platform: 'MacIntel',
          userAgent:
            'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15',
        },
      ],
    ])('%s: how to use it on a computer, and not a word about an app', async (_name, env) => {
      const el = await finishAndStay(env, `/convite?m=tv#${SECRET}`);
      expect(el.textContent).toContain('entre com este mesmo e-mail');
      const addresses = Array.from(el.querySelectorAll('.address'), (item) =>
        clean(item.textContent),
      );
      expect(addresses).toEqual([location.host, `${location.host}/conectar`]);
      expect(el.innerHTML).not.toMatch(/\bapp\b(?!-)|aplicativo|baix|download|instal|apk/i);
      expect(router().url).toBe('/convite');
      expect(el.querySelectorAll('button')).toHaveLength(1);
      expect(Array.from(el.querySelectorAll('a'), (link) => clean(link.textContent))).toEqual([
        'Ver Meu Uso em Perfil',
      ]);
      action(el, 'Continuar')!.click();
      await vi.waitFor(() => expect(router().url).toBe('/tv'));
    });

    it('Windows: continues here, with one line on connecting this computer', async () => {
      const el = await finishAndStay(WINDOWS);
      expect(action(el, 'Continuar')!.classList).toContain('primary');
      expect(action(el, 'Conectar Este Computador')!.getAttribute('href')).toBe('/conectar');
      expect(action(el, 'Baixar o app')).toBeUndefined();
      expect(router().url).toBe('/convite');
    });

    it.each<[string, InstallEnvInput]>([
      ['a device it cannot tell', DESKTOP_SITE],
      ['a Mac', { userAgent: `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) ${CHROME}` }],
    ])('%s: only "Continuar", and goes on alone as before', async (_name, env) => {
      const el = await finish(env);
      expect(
        Array.from(el.querySelectorAll('button, a'), (item) => clean(item.textContent)),
      ).toEqual(['Continuar']);
      await vi.waitFor(() => expect(router().url).toBe('/'), { timeout: WELCOME_MS + 2_000 });
    });

    it('inside the app: straight to the module, with no step', async () => {
      const el = await finish(
        { ...ANDROID, userAgent: `${ANDROID.userAgent} UniOverApp/1.0.0` },
        `/convite?m=tv#${SECRET}`,
      );
      await vi.waitFor(() => expect(router().url).toBe('/tv'), { timeout: WELCOME_MS / 2 });
      expect(el.textContent).not.toContain('Baixar');
    });

    it('survives a reload, with the module of the invite, and keeps no secret nor e-mail', async () => {
      await finish(ANDROID, `/convite?m=tv#${SECRET}`);
      const kept = JSON.stringify({ ...sessionStorage }) + JSON.stringify({ ...localStorage });
      expect(kept).not.toContain(SECRET);
      expect(kept).not.toContain('ana@exemplo.com');
      expect(kept).not.toContain('uma-senha-longa');

      api.refresh.mockResolvedValue({ accessToken: 't', expiresIn: 600 });
      const el = await reload(ANDROID);
      expect(el.querySelector('form')).toBeNull();
      expect(text(el, 'h1')).toBe('Tudo pronto');
      action(el, 'Usar no navegador')!.click();
      await vi.waitFor(() => expect(router().url).toBe('/tv'));
    });

    it('a reload does not leave alone, even where the step does', async () => {
      await finish(DESKTOP_SITE);
      api.refresh.mockResolvedValue({ accessToken: 't', expiresIn: 600 });
      const el = await reload(DESKTOP_SITE);
      await new Promise((resolve) => setTimeout(resolve, WELCOME_MS + 100));
      expect(router().url).toBe('/convite');
      expect(action(el, 'Continuar')).toBeDefined();
    });

    it('is over when the person signed out meanwhile', async () => {
      await finish(ANDROID);
      const el = await reload(ANDROID);
      expect(text(el, 'h1')).toBe('Convite não encontrado');
      expect(sessionStorage).toHaveLength(0);
    });

    it('gives way to another invite opened in the same tab', async () => {
      const el = await finish(ANDROID);
      await harness.navigateByUrl(`/convite#${'b'.repeat(43)}`);
      harness.fixture.detectChanges();
      expect(el.querySelector('form')).not.toBeNull();
      expect(sessionStorage).toHaveLength(0);
    });
  });
});
