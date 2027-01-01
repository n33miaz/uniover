import { Location } from '@angular/common';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { Component } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import published from '../../../../public/instalar/app.json';
import { routes } from '../../app.routes';
import { BRAND_MARK } from '../../core/brand/brand-mark';
import { InstallEnvInput } from '../../core/pwa/install-env';
import { INSTALL_ENV, INSTALL_NAVIGATE } from '../../core/pwa/install-hint.service';
import { SessionState } from '../../core/session/session-state';
import { InstallPage } from './install.page';

const WEBKIT = 'AppleWebKit/605.1.15 (KHTML, like Gecko)';
const CHROME = 'AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0';
const IPHONE = `Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) ${WEBKIT}`;
const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)';
const UA = {
  android: `Mozilla/5.0 (Linux; Android 14; SM-S711B) ${CHROME} Mobile Safari/537.36`,
  safari: `${IPHONE} Version/17.5 Mobile/15E148 Safari/604.1`,
  chromeIos: `${IPHONE} CriOS/126.0.6478.153 Mobile/15E148 Safari/604.1`,
  instagram: `${IPHONE} Mobile/21F90 Instagram 340.0.0.28.101 (iPhone14,5; iOS 17_5; pt_BR)`,
  windows: `Mozilla/5.0 (Windows NT 10.0; Win64; x64) ${CHROME} Safari/537.36`,
  mac: `${MAC} ${WEBKIT} Version/17.5 Safari/605.1.15`,
};

interface Setup {
  env?: Partial<InstallEnvInput>;
  path?: string;
}

async function open(userAgent: string, setup: Setup = {}): Promise<ComponentFixture<InstallPage>> {
  TestBed.configureTestingModule({
    providers: [
      provideRouter([]),
      provideHttpClient(),
      provideHttpClientTesting(),
      { provide: INSTALL_ENV, useValue: { userAgent, ...setup.env } },
    ],
  });
  if (setup.path) TestBed.inject(Location).go(setup.path);
  const fixture = TestBed.createComponent(InstallPage);
  await fixture.whenStable();
  return fixture;
}

const root = (fixture: ComponentFixture<unknown>) => fixture.nativeElement as HTMLElement;
const here = (fixture: ComponentFixture<unknown>) =>
  root(fixture).querySelector<HTMLElement>('.here')!;
const steps = (host: HTMLElement) => [...host.querySelectorAll('.steps li')].map(text);
/** The closed part of the page with this title. */
const closed = (fixture: ComponentFixture<unknown>, title: string) =>
  [...root(fixture).querySelectorAll('details')].find(
    (item) => text(item.querySelector('summary')) === title,
  );
const card = (fixture: ComponentFixture<unknown>, system: string) =>
  root(fixture).querySelector<HTMLElement>(`[data-system=${system}]`)!;
const text = (element: Element | null | undefined) =>
  (element?.textContent ?? '').replace(/\s+/g, ' ').trim();
const button = (host: HTMLElement, name: string) =>
  [...host.querySelectorAll('button')].find((item) => text(item) === name);
const link = (host: HTMLElement, name: string) =>
  [...host.querySelectorAll('a')].find((item) => text(item) === name);

/** The one-time request that Chromium hands to the page. */
async function offerInstall(fixture: ComponentFixture<unknown>, outcome: 'accepted' | 'dismissed') {
  const prompt = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
  const event = Object.assign(new Event('beforeinstallprompt', { cancelable: true }), {
    prompt,
    userChoice: Promise.resolve({ outcome }),
  });
  window.dispatchEvent(event);
  await fixture.whenStable();
  return prompt;
}

/** The Android app of the phone. `info` is the answer of its plugin; without it, the app is one that has no such plugin. */
async function openInApp(
  info?: () => Promise<object>,
  path?: string,
): Promise<ComponentFixture<InstallPage>> {
  vi.stubGlobal('Capacitor', { Plugins: info ? { UniOverTv: { info } } : {} });
  const fixture = await open(`${UA.android} UniOverApp/0.89.3`, { path });
  await fixture.whenStable();
  return fixture;
}

afterEach(() => vi.unstubAllGlobals());

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
});

describe('install page', () => {
  it('says how each system is updated', async () => {
    const page = text(root(await open(UA.windows)));
    expect(page).toContain('As telas se atualizam sozinhas.');
    expect(page).toContain('O programa do Windows também se atualiza sozinho.');
    expect(page).toContain(
      'No app do Android, funções novas pedem baixar de novo e instalar por cima: sua conta e seus ajustes continuam.',
    );
    expect(page).not.toMatch(/sem você fazer nada|nunca vai ver/);
  });

  it('is a public address: no session and no shell around it', async () => {
    const route = routes.find((item) => item.path === 'instalar');
    expect(route?.canMatch).toBeUndefined();
    expect(route?.canActivate).toBeUndefined();
    expect(await route?.loadComponent?.()).toBe(InstallPage);
  });

  it.each([
    ['Android', UA.android, ['iPhone', 'Windows', 'Mac']],
    ['iPhone', UA.safari, ['Android', 'Windows', 'Mac']],
    ['Windows', UA.windows, ['Mac', 'Android', 'iPhone']],
    ['Mac', UA.mac, ['Windows', 'Android', 'iPhone']],
  ])('shows only the %s in use and keeps the others closed', async (name, ua, others) => {
    const fixture = await open(ua);
    expect(text(root(fixture).querySelector('h1'))).toBe('Instale o UniOver');
    expect(here(fixture).dataset['system']).toBe(name);
    expect(here(fixture).innerHTML).toContain(BRAND_MARK.rightWave);
    const row = closed(fixture, 'Outros Aparelhos')!;
    expect([...row.querySelectorAll('h3')].map(text)).toEqual(others);
    expect([...root(fixture).querySelectorAll('details')].some((item) => item.open)).toBe(false);
    const primary = [...root(fixture).querySelectorAll('.primary')];
    expect(primary.length).toBeLessThanOrEqual(1);
    expect(primary.every((action) => here(fixture).contains(action))).toBe(true);
  });

  it.each([
    ['phone', UA.android, ['No Celular', 'No Computador'], [['iPhone'], ['Windows', 'Mac']]],
    ['computer', UA.windows, ['No Computador', 'No Celular'], [['Mac'], ['Android', 'iPhone']]],
  ])('keeps phones and computers apart, the kind in use first (%s)', async (_, ua, titles, all) => {
    const fixture = await open(ua);
    const groups = [...closed(fixture, 'Outros Aparelhos')!.querySelectorAll('section')];
    expect(groups.map((group) => text(group.querySelector('h2')))).toEqual(titles);
    expect(groups.map((group) => [...group.querySelectorAll('h3')].map(text))).toEqual(all);
  });

  it('tells how to install on the other systems in one short text', async () => {
    const fixture = await open(UA.windows);
    expect(text(card(fixture, 'iPhone').querySelector('.note'))).toBe(
      'Toque em Compartilhar. Escolha Adicionar à Tela de Início. Toque em Adicionar',
    );
    expect(text(card(fixture, 'Mac').querySelector('.note'))).toBe(
      'Instalar pelo Chrome ou Edge. No Safari: Arquivo > Adicionar ao Dock. Ainda não há programa para controlar o Mac.',
    );
  });

  it('keeps the text about updates closed, at the end', async () => {
    const fixture = await open(UA.android);
    const rows = [...root(fixture).querySelectorAll('summary')].map(text);
    expect(rows).toEqual([
      'Prefere não baixar?',
      'Outros Aparelhos',
      'Conferir o Arquivo do Android',
      'Atualizações',
    ]);
  });

  it.each(Object.values(UA))('names and links no other site (%s)', async (ua) => {
    const fixture = await open(ua);
    expect(root(fixture).innerHTML).not.toMatch(/https?:|github|\.com\b/i);
  });

  it('takes an iPad that calls itself a Mac for what it is', async () => {
    const fixture = await open(UA.mac, { env: { maxTouchPoints: 5 } });
    expect(here(fixture).dataset['system']).toBe('iPhone');
  });

  it('never asks anyone to turn a protection off', async () => {
    const fixture = await open(UA.windows);
    expect(text(root(fixture))).not.toMatch(/desativ|deslig|desabilit|sempre permit/i);
  });
});

describe('install page on Android', () => {
  const download = (fixture: ComponentFixture<unknown>) =>
    link(here(fixture), 'Baixar o App para Android');
  const address =
    'Para baixar a versão nova, abra uniover.onrender.com/instalar no navegador do celular.';
  const shortcut = 'Criar um atalho';
  const second = (fixture: ComponentFixture<unknown>) => closed(fixture, 'Prefere não baixar?');
  const menu = 'no menu do navegador, escolha instalar ou adicionar à tela inicial';

  it('starts with the download alone, from the site itself', async () => {
    const fixture = await open(UA.android);
    expect(download(fixture)?.getAttribute('href')).toBe('/instalar/uniover.apk');
    expect(download(fixture)?.getAttribute('download')).toBe('uniover.apk');
    expect(download(fixture)?.classList).toContain('primary');
    expect(steps(here(fixture))).toEqual([]);
    expect(here(fixture).querySelectorAll('a, button')).toHaveLength(1);
  });

  it('shows the three steps after the touch, and the download turns quiet', async () => {
    const fixture = await open(UA.android);
    const touched = download(fixture)!;
    touched.addEventListener('click', (event) => event.preventDefault());
    touched.click();
    await fixture.whenStable();
    expect(steps(here(fixture))).toEqual([
      'Abra o arquivo baixado',
      'O Android pede para liberar instalações por este navegador: permita para ele',
      'Toque em Instalar',
    ]);
    expect(text(here(fixture))).toContain('É o aviso de sempre para apps de fora da loja.');
    // The same link: the focus stays, and the file can be asked for again.
    expect(link(here(fixture), 'Baixar de Novo')).toBe(touched);
    expect(touched.classList).not.toContain('primary');
  });

  it('has a live region waiting for the steps', async () => {
    const fixture = await open(UA.android);
    expect(here(fixture).querySelector('[aria-live=polite]')?.childElementCount).toBe(0);
  });

  it('keeps the code of the file closed until someone wants to check it', async () => {
    const check = closed(await open(UA.android), 'Conferir o Arquivo do Android')!;
    expect(check.open).toBe(false);
    expect(text(check.querySelector('code'))).toBe(published.android.sha256);
  });

  it('teaches the browser shortcut as the second way', async () => {
    const fixture = await open(UA.android);
    expect(text(second(fixture))).toContain(menu);
    expect(button(root(fixture), shortcut)).toBeUndefined();
  });

  it('opens the dialog of the shortcut with a quiet button and says when it is done', async () => {
    const fixture = await open(UA.android);
    const prompt = await offerInstall(fixture, 'accepted');
    expect(button(second(fixture)!, shortcut)!.classList).not.toContain('primary');
    button(second(fixture)!, shortcut)!.click();
    await fixture.whenStable();
    expect(prompt).toHaveBeenCalledOnce();
    expect(text(here(fixture).querySelector('[role=status]'))).toBe(
      'Pronto. O UniOver já está na sua tela inicial.',
    );
    expect(second(fixture)).toBeUndefined();
    expect(link(here(fixture), 'Abrir')?.getAttribute('href')).toBe('/');
    expect(download(fixture)).toBeDefined();
  });

  it('goes back to the menu of the browser after a refusal', async () => {
    const fixture = await open(UA.android);
    await offerInstall(fixture, 'dismissed');
    button(second(fixture)!, shortcut)!.click();
    await fixture.whenStable();
    expect(text(second(fixture))).toContain(menu);
  });

  it('still offers the app to who opened the page from the browser shortcut', async () => {
    const matchMedia = (query: string) => ({ matches: query === '(display-mode: standalone)' });
    const fixture = await open(UA.android, { env: { matchMedia } });
    expect(download(fixture)).toBeDefined();
    expect(text(root(fixture))).not.toContain('Já está instalado');
    expect(second(fixture)).toBeUndefined();
  });

  it('is already installed only inside the native app', async () => {
    const fixture = await openInApp(async () => ({ build: published.android.build }));
    expect(text(here(fixture).querySelector('[role=status]'))).toBe('Já está instalado');
    expect(text(here(fixture))).not.toContain(address);
    expect(link(here(fixture), 'Abrir')?.classList).toContain('primary');
    expect(download(fixture)).toBeUndefined();
    expect(steps(here(fixture))).toEqual([]);
    expect(closed(fixture, 'Conferir o Arquivo do Android')).toBeUndefined();
    expect(second(fixture)).toBeUndefined();
    expect(link(card(fixture, 'Windows'), 'Baixar para Windows')).toBeDefined();
  });

  it('offers nothing to an app newer than the one of the site', async () => {
    const fixture = await openInApp(async () => ({ build: published.android.build + 1 }));
    expect(download(fixture)).toBeUndefined();
    expect(text(here(fixture))).not.toContain(address);
  });

  it('offers the same download inside an app with an older build', async () => {
    const fixture = await openInApp(async () => ({ build: published.android.build - 1 }));
    expect(download(fixture)?.getAttribute('href')).toBe('/instalar/uniover.apk');
    // The WebView does nothing with this attribute: the app opens a plain link.
    expect(download(fixture)?.hasAttribute('download')).toBe(false);
    expect(text(here(fixture))).not.toContain(address);
    expect(text(here(fixture).querySelector('[role=status]'))).toBe('Já está instalado');
    expect([...here(fixture).querySelectorAll('.primary')].map(text)).toEqual(['Abrir']);
    expect(steps(here(fixture))).toEqual([]);
    expect(closed(fixture, 'Conferir o Arquivo do Android')).toBeUndefined();
    expect(second(fixture)).toBeUndefined();
  });

  it.each<[string, (() => Promise<object>) | undefined]>([
    ['has no plugin', undefined],
    ['does not tell its build', async () => ({ version: 2 })],
    ['refuses to answer', () => Promise.reject(new Error('origin'))],
  ])('sends to the browser of the phone who has an app that %s', async (_, info) => {
    const fixture = await openInApp(info);
    expect(text(here(fixture))).toContain(address);
    expect(download(fixture)).toBeUndefined();
    expect(text(here(fixture).querySelector('[role=status]'))).toBe('Já está instalado');
  });

  it('is offered as a download on the other devices too', async () => {
    const fixture = await open(UA.windows);
    const offered = link(card(fixture, 'Android'), 'Baixar o app')!;
    expect(offered.getAttribute('href')).toBe('/instalar/uniover.apk');
    expect(offered.classList).not.toContain('primary');
  });
});

describe('install page opened to replace the old web app', () => {
  const navigate = vi.fn<(url: string) => void>();
  const path = '/instalar?trocar';
  let visibility: DocumentVisibilityState;

  beforeEach(() => {
    navigate.mockClear();
    visibility = 'visible';
    vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility);
    TestBed.overrideProvider(INSTALL_NAVIGATE, { useValue: navigate });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    Reflect.deleteProperty(window, 'onbeforeinstallprompt');
  });

  /** A browser that has the install request, before it hands one over. */
  const withPrompt = () =>
    Object.defineProperty(window, 'onbeforeinstallprompt', { value: null, configurable: true });

  async function comeBack(fixture: ComponentFixture<unknown>) {
    for (const state of ['hidden', 'visible'] as const) {
      visibility = state;
      document.dispatchEvent(new Event('visibilitychange'));
    }
    await fixture.whenStable();
  }

  it.each([
    ['Chrome', 'Google Chrome', 'Toque em OK', 'Nunca toque em Desinstalar app.'],
    ['another browser', 'Other', 'Toque em OK ou Atualizar', 'Nunca toque em Desinstalar.'],
  ])('updates in place on Android, in the words of %s', async (_, brand, accept, never) => {
    vi.stubGlobal(
      'navigator',
      Object.create(navigator, { userAgentData: { value: { brands: [{ brand }] } } }),
    );
    const fixture = await open(UA.android, { path });
    expect(steps(here(fixture))).toHaveLength(2);
    expect(steps(here(fixture))[0]).toContain('Abra o UniOver pelo ícone');
    expect(steps(here(fixture))[1]).toContain(accept);
    expect(steps(here(fixture))[1]).toContain(never);
    expect(text(here(fixture))).not.toMatch(/desinstale|instale o uniover novo/i);
    expect(root(fixture).innerHTML).not.toMatch(/\.apk|download|SHA-256|conectar/);
    expect(root(fixture).querySelectorAll('a')).toHaveLength(0);
  });

  it.each([
    ['Windows', UA.windows],
    ['Mac', UA.mac],
  ])('offers no file on %s: remove the old one, then install', async (_, ua) => {
    const fixture = await open(ua, { path });
    expect(steps(here(fixture))[0]).toContain('Desinstale o UniOver antigo');
    expect(steps(here(fixture))[1]).toContain('Instale o UniOver novo');
    expect(root(fixture).innerHTML).not.toMatch(/\.apk|download|SHA-256|conectar/);
    expect(root(fixture).querySelectorAll('a')).toHaveLength(0);
    expect(button(root(fixture), 'Instalar')).toBeUndefined();
    expect(text(here(fixture))).toContain('escolha instalar ou adicionar à tela inicial');
  });

  it('gives the button when the request of the browser arrives, and installs with it', async () => {
    withPrompt();
    const fixture = await open(UA.android, { path });
    expect(text(here(fixture))).toContain('o botão de instalar aparece aqui');
    const prompt = await offerInstall(fixture, 'accepted');
    expect(button(here(fixture), 'Instalar')!.classList).toContain('primary');
    // The browser only asks when the app is not there: nothing to update, only to install.
    expect(steps(here(fixture))).toHaveLength(1);
    expect(steps(here(fixture))[0]).toContain('Instale o UniOver novo');
    button(here(fixture), 'Instalar')!.click();
    await fixture.whenStable();
    expect(prompt).toHaveBeenCalledOnce();
    expect(text(here(fixture).querySelector('[role=status]'))).toBe(
      'Pronto. O UniOver já está na sua tela inicial.',
    );
    expect(steps(here(fixture))).toEqual([]);
    expect(root(fixture).innerHTML).not.toContain('.apk');
    await comeBack(fixture);
    expect(navigate).not.toHaveBeenCalled();
  });

  it('does not take the old window for the new installation on a computer', async () => {
    const matchMedia = (query: string) => ({ matches: query === '(display-mode: standalone)' });
    const fixture = await open(UA.windows, { path, env: { matchMedia } });
    expect(steps(here(fixture))[0]).toContain('Desinstale o UniOver antigo');
    expect(text(root(fixture))).not.toContain('Já está instalado');
  });

  it('gives the button also when the browser had said that the old one was installed', async () => {
    const id = `${location.origin}/`;
    vi.stubGlobal(
      'navigator',
      Object.create(navigator, {
        getInstalledRelatedApps: { value: async () => [{ platform: 'webapp', id }] },
      }),
    );
    const fixture = await open(UA.android, { path });
    await offerInstall(fixture, 'accepted');
    expect(button(here(fixture), 'Instalar')).toBeDefined();
  });

  it('asks the browser again when the person comes back without a request', async () => {
    withPrompt();
    const fixture = await open(UA.android, { path });
    await comeBack(fixture);
    expect(navigate).toHaveBeenCalledExactlyOnceWith(location.href);
  });

  it('stays as it is on the way back with a request, or in a browser that has none', async () => {
    const fixture = await open(UA.android, { path });
    await comeBack(fixture);
    withPrompt();
    await offerInstall(fixture, 'accepted');
    await comeBack(fixture);
    expect(navigate).not.toHaveBeenCalled();
  });

  it('changes nothing in the Android app nor on an iPhone', async () => {
    const app = await openInApp(async () => ({ build: published.android.build - 1 }), path);
    expect(link(here(app), 'Baixar o App para Android')).toBeDefined();
    TestBed.resetTestingModule();
    const iphone = await open(UA.safari, { path });
    expect(steps(here(iphone))[0]).toBe('Toque em Compartilhar');
  });
});

describe('install page on iPhone', () => {
  const notice = 'Abra esta página no Safari para instalar.';

  it('teaches the three taps in Safari', async () => {
    const fixture = await open(UA.safari);
    expect(text(here(fixture))).toContain('O Safari cria o atalho em três toques.');
    expect(text(here(fixture).querySelector('h2'))).toBe('Adicionar à Tela de Início');
    expect(steps(here(fixture))).toEqual([
      'Toque em Compartilhar',
      'Escolha Adicionar à Tela de Início',
      'Toque em Adicionar',
    ]);
    expect(text(root(fixture))).not.toContain(notice);
  });

  it.each([
    ['another browser', UA.chromeIos],
    ['a browser inside another app', UA.instagram],
  ])('sends %s to Safari', async (_, ua) => {
    expect(text(here(await open(ua)))).toContain(notice);
  });

  it('recognizes the installed app, only for the device in use', async () => {
    const fixture = await open(UA.safari, { env: { standalone: true } });
    expect(text(here(fixture))).toContain('Já está instalado');
    expect(link(here(fixture), 'Abrir')?.getAttribute('href')).toBe('/');
    expect(here(fixture).querySelector('.steps')).toBeNull();
    expect(text(card(fixture, 'Android'))).not.toContain('Já está instalado');
  });
});

describe('install page on a computer', () => {
  it('leads to the signed-in download on Windows', async () => {
    const fixture = await open(UA.windows);
    expect(link(here(fixture), 'Baixar para Windows')?.getAttribute('href')).toBe('/conectar');
    expect(text(here(fixture))).toContain('O programa deixa você controlar este PC pelo celular.');
    expect(root(fixture).querySelector('a[href$=".exe"]')).toBeNull();
  });

  it('explains the unknown publisher to who looks for Windows on another device', async () => {
    expect(text(card(await open(UA.android), 'Windows'))).toContain(
      'O Windows pode mostrar um aviso de editor desconhecido. Toque em Mais informações e depois em Executar assim mesmo.',
    );
  });

  it('keeps the download of the PC program next to the installed web app', async () => {
    const matchMedia = (query: string) => ({ matches: query === '(display-mode: standalone)' });
    const fixture = await open(UA.windows, { env: { matchMedia } });
    expect(link(here(fixture), 'Baixar para Windows')).toBeDefined();
    expect(text(here(fixture))).toContain('Já está instalado');
  });

  it('installs by button on the Mac only when the browser allows it', async () => {
    const fixture = await open(UA.mac);
    expect(text(here(fixture))).toContain('Use o UniOver no Mac pelo navegador.');
    expect(text(here(fixture))).toContain('No Safari: Arquivo > Adicionar ao Dock');
    expect(text(here(fixture))).toContain('Ainda não há programa para controlar o Mac.');
    expect(button(here(fixture), 'Instalar pelo Chrome ou Edge')).toBeUndefined();
    const prompt = await offerInstall(fixture, 'accepted');
    expect(button(here(fixture), 'Instalar pelo Chrome ou Edge')!.classList).toContain('primary');
    button(here(fixture), 'Instalar pelo Chrome ou Edge')!.click();
    await fixture.whenStable();
    expect(prompt).toHaveBeenCalledOnce();
    expect(text(here(fixture))).toContain('Já está instalado');
  });
});

describe('the way back', () => {
  @Component({ template: '' })
  class Blank {}

  const ACCOUNT = '00000000-0000-4000-8000-000000000001';

  /** Goes through `urls` in order; the last one is the page. */
  async function visit(...urls: string[]) {
    TestBed.configureTestingModule({
      providers: [
        provideRouter([
          { path: 'instalar', component: InstallPage },
          { path: '**', component: Blank },
        ]),
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: INSTALL_ENV, useValue: { userAgent: UA.android } },
      ],
    });
    const harness = await RouterTestingHarness.create();
    const router = TestBed.inject(Router);
    // The back of the browser reaches the router, as in the app.
    router.setUpLocationChangeListener();
    for (const url of urls) await harness.navigateByUrl(url);
    const el = () => harness.fixture.nativeElement as HTMLElement;
    const back = () => el().querySelector<HTMLButtonElement>('button[aria-label="Voltar"]');
    const arrive = async (url: string) => {
      await vi.waitFor(() => expect(router.url).toBe(url));
      await harness.fixture.whenStable();
    };
    return { harness, router, el, back, arrive };
  }

  it('is not there without a session: the page keeps its own title', async () => {
    const { el, back } = await visit('/ajustes', '/instalar');
    expect(back()).toBeNull();
    expect([...el().querySelectorAll('h1')].map(text)).toEqual(['Instale o UniOver']);
  });

  describe('with a session', () => {
    beforeEach(() => localStorage.setItem('uniover.account-id', ACCOUNT));

    it('shows the bar of the other screens, with one title', async () => {
      const { el, back } = await visit('/instalar');
      expect(back()).not.toBeNull();
      expect([...el().querySelectorAll('h1')].map(text)).toEqual(['Instalar o UniOver']);
    });

    it('returns to the screen it came from', async () => {
      const { router, back, arrive } = await visit('/ajustes', '/instalar');
      const go = vi.spyOn(router, 'navigateByUrl');
      back()!.click();
      await arrive('/ajustes');
      // A step back in the history, not one more entry.
      expect(go).not.toHaveBeenCalledWith('/');
    });

    it('goes to the start of the app when the page was opened by its address', async () => {
      const { back, arrive } = await visit('/instalar');
      back()!.click();
      await arrive('/');
    });

    it('goes to the start also after a visit to another screen and the back of the browser', async () => {
      const { back, arrive } = await visit('/instalar', '/conectar');
      TestBed.inject(Location).back();
      await arrive('/instalar');
      back()!.click();
      await arrive('/');
    });

    it('goes away when the session turns out to be over', async () => {
      const { el, back, harness } = await visit('/instalar');
      TestBed.inject(SessionState).clear();
      await harness.fixture.whenStable();
      expect(back()).toBeNull();
      expect(text(el().querySelector('h1'))).toBe('Instale o UniOver');
    });
  });
});
