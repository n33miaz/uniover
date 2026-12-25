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
import { INSTALL_ENV } from '../../core/pwa/install-hint.service';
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
  const fixture = TestBed.createComponent(InstallPage);
  await fixture.whenStable();
  return fixture;
}

const root = (fixture: ComponentFixture<unknown>) => fixture.nativeElement as HTMLElement;
const here = (fixture: ComponentFixture<unknown>) =>
  root(fixture).querySelector<HTMLElement>('.here')!;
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
async function openInApp(info?: () => Promise<object>): Promise<ComponentFixture<InstallPage>> {
  vi.stubGlobal('Capacitor', { Plugins: info ? { UniOverTv: { info } } : {} });
  const fixture = await open(`${UA.android} UniOverApp/0.89.3`);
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
    ['Android', UA.android, ['Celular', 'Android', 'iPhone', 'Computador', 'Windows', 'Mac']],
    ['iPhone', UA.safari, ['Celular', 'iPhone', 'Android', 'Computador', 'Windows', 'Mac']],
    ['Windows', UA.windows, ['Computador', 'Windows', 'Mac', 'Celular', 'Android', 'iPhone']],
    ['Mac', UA.mac, ['Computador', 'Mac', 'Windows', 'Celular', 'Android', 'iPhone']],
  ])('puts the group and the card of the %s in use first', async (name, ua, order) => {
    const fixture = await open(ua);
    expect(text(root(fixture).querySelector('h1'))).toBe('Instale o UniOver');
    expect([...root(fixture).querySelectorAll('.group h2, .group h3')].map(text)).toEqual(order);
    expect(here(fixture).dataset['system']).toBe(name);
    const primary = [...root(fixture).querySelectorAll('.primary')];
    expect(primary.length).toBeLessThanOrEqual(1);
    expect(primary.every((action) => here(fixture).contains(action))).toBe(true);
  });

  it('shows both downloads with the same icon and the same name', async () => {
    const fixture = await open(UA.android);
    const apps = ['Android', 'Windows'].map((system) =>
      card(fixture, system).querySelector('.app')!,
    );
    expect(apps.map(text)).toEqual(['uniover', 'uniover']);
    expect(apps[0].innerHTML).toBe(apps[1].innerHTML);
    expect(apps[0].innerHTML).toContain(BRAND_MARK.rightWave);
    expect(root(fixture).querySelectorAll('.app')).toHaveLength(2);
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
  const download = (fixture: ComponentFixture<unknown>) => link(here(fixture), 'Baixar o app');
  const address =
    'Para baixar a versão nova, abra uniover.onrender.com/instalar no navegador do celular.';
  const shortcut = 'Criar um atalho';
  const menu = 'no menu do navegador, escolha instalar ou adicionar à tela inicial';

  it('downloads the app from the site itself and explains the three steps', async () => {
    const fixture = await open(UA.android);
    expect(download(fixture)?.getAttribute('href')).toBe('/instalar/uniover.apk');
    expect(download(fixture)?.getAttribute('download')).toBe('uniover.apk');
    expect(download(fixture)?.classList).toContain('primary');
    expect([...here(fixture).querySelectorAll('.steps li')].map(text)).toEqual([
      'Abra o arquivo baixado',
      'O Android pede para liberar instalações por este navegador: permita para ele',
      'Toque em Instalar',
    ]);
    expect(text(here(fixture))).toContain('É o aviso de sempre para apps de fora da loja.');
  });

  it('keeps the code of the file closed until someone wants to check it', async () => {
    const fixture = await open(UA.android);
    const check = here(fixture).querySelector('details')!;
    expect(check.open).toBe(false);
    expect(text(check.querySelector('summary'))).toBe('Conferir o arquivo');
    expect(text(check.querySelector('code'))).toBe(published.android.sha256);
  });

  it('teaches the browser shortcut as the second way', async () => {
    const fixture = await open(UA.android);
    expect(text(here(fixture))).toContain(menu);
    expect(button(here(fixture), shortcut)).toBeUndefined();
  });

  it('opens the dialog of the shortcut with a quiet button and says when it is done', async () => {
    const fixture = await open(UA.android);
    const prompt = await offerInstall(fixture, 'accepted');
    expect(button(here(fixture), shortcut)!.classList).not.toContain('primary');
    button(here(fixture), shortcut)!.click();
    await fixture.whenStable();
    expect(prompt).toHaveBeenCalledOnce();
    expect(text(here(fixture).querySelector('[role=status]'))).toBe(
      'Pronto. O UniOver já está na sua tela inicial.',
    );
    expect(button(here(fixture), shortcut)).toBeUndefined();
    expect(link(here(fixture), 'Abrir')?.getAttribute('href')).toBe('/');
    expect(download(fixture)).toBeDefined();
  });

  it('goes back to the menu of the browser after a refusal', async () => {
    const fixture = await open(UA.android);
    await offerInstall(fixture, 'dismissed');
    button(here(fixture), shortcut)!.click();
    await fixture.whenStable();
    expect(text(here(fixture))).toContain(menu);
  });

  it('still offers the app to who opened the page from the browser shortcut', async () => {
    const matchMedia = (query: string) => ({ matches: query === '(display-mode: standalone)' });
    const fixture = await open(UA.android, { env: { matchMedia } });
    expect(download(fixture)).toBeDefined();
    expect(text(root(fixture))).not.toContain('Já está instalado');
    expect(text(here(fixture))).not.toContain(menu);
  });

  it('is already installed only inside the native app', async () => {
    const fixture = await openInApp(async () => ({ build: published.android.build }));
    expect(text(here(fixture).querySelector('[role=status]'))).toBe('Já está instalado');
    expect(here(fixture).querySelector('.app')).toBeNull();
    expect(text(here(fixture))).not.toContain(address);
    expect(link(here(fixture), 'Abrir')?.classList).toContain('primary');
    expect(download(fixture)).toBeUndefined();
    expect(here(fixture).querySelector('.steps, details')).toBeNull();
    expect(link(card(fixture, 'Windows'), 'Baixar para Windows')).toBeDefined();
  });

  it('offers nothing to an app newer than the one of the site', async () => {
    const fixture = await openInApp(async () => ({ build: published.android.build + 1 }));
    expect(here(fixture).querySelector('.app')).toBeNull();
  });

  it('offers the same download inside an app with an older build', async () => {
    const fixture = await openInApp(async () => ({ build: published.android.build - 1 }));
    expect(download(fixture)?.getAttribute('href')).toBe('/instalar/uniover.apk');
    // The WebView does nothing with this attribute: the app opens a plain link.
    expect(download(fixture)?.hasAttribute('download')).toBe(false);
    expect(text(here(fixture))).not.toContain(address);
    expect(text(here(fixture).querySelector('[role=status]'))).toBe('Já está instalado');
    expect([...here(fixture).querySelectorAll('.primary')].map(text)).toEqual(['Abrir']);
    expect(here(fixture).querySelector('.steps, details')).toBeNull();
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
    expect(text(card(fixture, 'Android'))).toContain(menu);
  });
});

describe('install page on iPhone', () => {
  const notice = 'Abra esta página no Safari para instalar.';

  it('teaches the three taps in Safari', async () => {
    const fixture = await open(UA.safari);
    expect(text(here(fixture))).toContain(
      'No iPhone não há app para baixar: o Safari cria um atalho, em três toques.',
    );
    expect([...here(fixture).querySelectorAll('.steps li')].map(text)).toEqual([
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
  it('leads to the signed-in download on Windows and explains the unknown publisher', async () => {
    const fixture = await open(UA.windows);
    expect(link(here(fixture), 'Baixar para Windows')?.getAttribute('href')).toBe('/conectar');
    expect(text(here(fixture))).toContain('O programa deixa você controlar este PC pelo celular.');
    expect(text(here(fixture))).toContain(
      'O Windows pode mostrar um aviso de editor desconhecido. Toque em Mais informações e depois em Executar assim mesmo.',
    );
    expect(root(fixture).querySelector('a[href$=".exe"]')).toBeNull();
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
    expect(text(here(fixture))).toContain('No Safari: Arquivo > Adicionar ao Dock.');
    expect(text(here(fixture))).toContain('Ainda não há programa para controlar o Mac.');
    expect(button(here(fixture), 'Instalar pelo Chrome ou Edge')).toBeUndefined();
    const prompt = await offerInstall(fixture, 'accepted');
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
      expect([...el().querySelectorAll('h1')].map(text)).toEqual(['Instalar o uniover']);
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
