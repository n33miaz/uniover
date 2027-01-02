import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import {
  APP_HANDOVER_ENV,
  APP_HANDOVER_NAVIGATE,
} from '../native/app-handover/app-handover.service';
import { InstallEnvInput } from '../pwa/install-env';
import { ANDROID_GUIDE } from '../pwa/install-guides';
import { InviteReady, InviteStep, inviteStep } from './invite-ready';

const CHROME = 'AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0';
const ANDROID_UA = `Mozilla/5.0 (Linux; Android 14; SM-S711B) ${CHROME} Mobile Safari/537.36`;
const FIREFOX_UA = 'Mozilla/5.0 (Android 14; Mobile; rv:127.0) Gecko/127.0 Firefox/127.0';

const ANDROID: InstallEnvInput = {
  userAgent: ANDROID_UA,
  platform: 'Linux armv81',
  uaPlatform: 'Android',
  maxTouchPoints: 5,
};

describe('inviteStep', () => {
  const cases: [string, InstallEnvInput, InviteStep][] = [
    ['the app itself', { ...ANDROID, userAgent: `${ANDROID_UA} UniOverApp/1.0.0` }, 'shell'],
    ['an Android browser', ANDROID, 'android'],
    [
      'a browser inside another Android app',
      { ...ANDROID, userAgent: `${ANDROID_UA} Instagram 340.0` },
      'android-in-app',
    ],
    [
      'an iPhone',
      {
        userAgent:
          'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) Version/17.5 Safari/604.1',
        platform: 'iPhone',
        maxTouchPoints: 5,
      },
      'apple',
    ],
    [
      'a Windows computer',
      {
        userAgent: `Mozilla/5.0 (Windows NT 10.0; Win64; x64) ${CHROME}`,
        platform: 'Win32',
        maxTouchPoints: 0,
      },
      'windows',
    ],
    [
      'another computer',
      {
        userAgent: `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) ${CHROME}`,
        platform: 'MacIntel',
        maxTouchPoints: 0,
      },
      'plain',
    ],
    ['an empty environment', { userAgent: '' }, 'plain'],
  ];

  it.each(cases)('answers for %s', (_, env, step) => {
    expect(inviteStep(env)).toBe(step);
  });
});

describe('InviteReady', () => {
  const navigate = vi.fn<(url: string) => void>();

  afterEach(() => Reflect.deleteProperty(navigator, 'clipboard'));

  interface Setup {
    path?: string | null;
    leaving?: boolean;
    withoutApp?: boolean;
    userAgent?: string;
    clipboard?: { writeText: (text: string) => Promise<void> };
  }

  async function setup(step: InviteStep, options: Setup = {}) {
    navigate.mockReset();
    // Read once, when the component is built.
    Object.defineProperty(navigator, 'clipboard', {
      value: options.clipboard,
      configurable: true,
    });
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        {
          provide: APP_HANDOVER_ENV,
          useValue: {
            userAgent: options.userAgent ?? ANDROID_UA,
            topLevel: true,
            automated: false,
          },
        },
        { provide: APP_HANDOVER_NAVIGATE, useValue: navigate },
      ],
    });
    const fixture = TestBed.createComponent(InviteReady);
    fixture.componentRef.setInput('step', step);
    fixture.componentRef.setInput('path', options.path ?? null);
    fixture.componentRef.setInput('leaving', options.leaving ?? false);
    fixture.componentRef.setInput('withoutApp', options.withoutApp ?? false);
    const proceed = vi.fn();
    fixture.componentInstance.proceed.subscribe(proceed);
    await fixture.whenStable();
    return { fixture, el: fixture.nativeElement as HTMLElement, proceed };
  }

  const text = (el: Element, selector: string) =>
    el.querySelector(selector)?.textContent?.replace(/\s+/g, ' ').trim() ?? null;

  const button = (el: HTMLElement, label: string) =>
    [...el.querySelectorAll('button')].find((item) => item.textContent?.trim() === label);

  it.each(['android', 'android-in-app', 'apple', 'windows', 'plain'] as const)(
    'leads to the use of the account in Perfil, last: %s',
    async (step) => {
      const { el } = await setup(step);
      const link = [...el.querySelectorAll('a, button')].at(-1)!;
      expect(link.textContent?.trim()).toBe('Ver Meu Uso em Perfil');
      expect(link.getAttribute('href')).toBe('/ajustes/perfil#usage-title');
    },
  );

  it('offers nothing to read when the page goes on by itself', async () => {
    const { el } = await setup('plain', { leaving: true });
    expect(el.querySelector('a')).toBeNull();
  });

  it('says that the account is created, or that the app is opening', async () => {
    const { fixture, el } = await setup('plain');
    expect(text(el, '.detail')).toBe('Sua conta está criada.');

    fixture.componentRef.setInput('leaving', true);
    await fixture.whenStable();
    expect(text(el, '.detail')).toBe('Abrindo o UniOver…');
  });

  it.each<[InviteStep, boolean, boolean]>([
    ['android', true, true],
    ['android', false, false],
    ['apple', true, false],
  ])('on %s with withoutApp=%s shows the missing app advice: %s', async (step, without, shown) => {
    const { el } = await setup(step, { withoutApp: without });

    expect(el.querySelector('.advice') !== null).toBe(shown);
  });

  it('offers the file, its steps and the browser on Android', async () => {
    const { el, proceed } = await setup('android');

    const link = el.querySelector('a[download]')!;
    expect(link.getAttribute('href')).toBe(ANDROID_GUIDE.download.url);
    expect(link.getAttribute('download')).toBe(ANDROID_GUIDE.download.file);
    expect(el.querySelectorAll('.steps li')).toHaveLength(ANDROID_GUIDE.steps.length);

    button(el, 'Usar no navegador')!.click();
    expect(proceed).toHaveBeenCalledTimes(1);
    expect(navigate).not.toHaveBeenCalled();
  });

  it.each([
    ['the screen of the module', '/tv', '/tv'],
    ['the sign in without a module', null, '/entrar'],
  ])('opens in the app %s', async (_, path, screen) => {
    const { el, proceed } = await setup('android', { path });

    button(el, 'Abrir o app')!.click();

    expect(navigate).toHaveBeenCalledTimes(1);
    const url = navigate.mock.calls[0][0];
    expect(url.startsWith(`intent://${location.host}${screen}#Intent;`)).toBe(true);
    const back = `${location.origin}/convite?sem-app=1`;
    expect(url).toContain(`S.browser_fallback_url=${encodeURIComponent(back)};end`);
    expect(proceed).not.toHaveBeenCalled();
  });

  it('does not navigate for a path that is more than a screen', async () => {
    const { el } = await setup('android', { path: '/tv?token=abc' });

    button(el, 'Abrir o app')!.click();

    expect(navigate).not.toHaveBeenCalled();
  });

  it('tells where the app is when the browser cannot open it', async () => {
    const { el } = await setup('android', { userAgent: FIREFOX_UA });

    expect(button(el, 'Abrir o app')).toBeUndefined();
    expect(el.textContent).toContain('abra o UniOver na tela inicial');
  });

  it('copies the install address from inside another app', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    const { fixture, el, proceed } = await setup('android-in-app', { clipboard: { writeText } });

    expect(text(el, 'p.address')).toBe(`${location.host}/instalar`);
    button(el, 'Copiar Endereço')!.click();
    await fixture.whenStable();

    expect(writeText).toHaveBeenCalledWith(`${location.origin}/instalar`);
    expect(text(el, '.copied')).toBe('Endereço copiado.');
    const stay = button(el, 'Continuar aqui')!;
    expect(stay.classList).toContain('secondary');
    stay.click();
    expect(proceed).toHaveBeenCalledTimes(1);
  });

  it('asks to type the address when the copy is refused', async () => {
    const writeText = vi.fn().mockRejectedValue(new Error('denied'));
    const { fixture, el } = await setup('android-in-app', { clipboard: { writeText } });

    button(el, 'Copiar Endereço')!.click();
    await fixture.whenStable();

    expect(text(el, '.copied')).toContain('Não deu para copiar');
  });

  it('makes staying the main action without a clipboard', async () => {
    const { el } = await setup('android-in-app');

    expect(button(el, 'Copiar Endereço')).toBeUndefined();
    expect(button(el, 'Continuar aqui')!.classList).toContain('primary');
  });

  it.each<[InviteStep, boolean, boolean]>([
    ['apple', true, false],
    ['windows', false, true],
    ['plain', false, false],
    ['shell', false, false],
  ])('on %s continues, with computer help: %s, connect link: %s', async (step, help, connect) => {
    const { el, proceed } = await setup(step);

    expect(el.textContent?.includes(`${location.host}/conectar`)).toBe(help);
    expect(el.querySelector('a[href="/conectar"]') !== null).toBe(connect);
    expect(el.querySelector('a[download]')).toBeNull();
    button(el, 'Continuar')!.click();
    expect(proceed).toHaveBeenCalledTimes(1);
  });

  it('moves the focus to what the step says', async () => {
    const { fixture, el } = await setup('plain');
    document.body.append(el);

    fixture.componentInstance.focus();

    expect(document.activeElement).toBe(el.querySelector('.copy'));
    el.remove();
  });
});
