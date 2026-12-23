import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { routes } from '../../app.routes';
import { InstallEnvInput } from '../../core/pwa/install-env';
import { INSTALL_ENV } from '../../core/pwa/install-hint.service';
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
const hero = (fixture: ComponentFixture<unknown>) =>
  root(fixture).querySelector<HTMLElement>('.hero')!;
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

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
});

describe('install page', () => {
  it('is a public address: no session and no shell around it', async () => {
    const route = routes.find((item) => item.path === 'instalar');
    expect(route?.canMatch).toBeUndefined();
    expect(route?.canActivate).toBeUndefined();
    expect(await route?.loadComponent?.()).toBe(InstallPage);
  });

  it.each([
    ['android', UA.android, 'Android', ['iPhone', 'Windows', 'Mac']],
    ['iphone', UA.safari, 'iPhone', ['Android', 'Windows', 'Mac']],
    ['windows', UA.windows, 'Windows', ['Android', 'iPhone', 'Mac']],
    ['mac', UA.mac, 'Mac', ['Android', 'iPhone', 'Windows']],
  ])('opens on the %s in use and keeps the other systems below', async (_, ua, name, others) => {
    const fixture = await open(ua);
    expect(text(root(fixture).querySelector('h1'))).toBe('Instale o UniOver');
    expect(hero(fixture).dataset['system']).toBe(name);
    expect(text(root(fixture).querySelector('.others h2'))).toBe('Outros aparelhos');
    expect([...root(fixture).querySelectorAll('.others h3')].map(text)).toEqual(others);
    expect(root(fixture).querySelectorAll('.primary').length).toBeLessThanOrEqual(1);
  });

  it('takes an iPad that calls itself a Mac for what it is', async () => {
    const fixture = await open(UA.mac, { env: { maxTouchPoints: 5 } });
    expect(hero(fixture).dataset['system']).toBe('iPhone');
  });

  it('never asks anyone to turn a protection off', async () => {
    const fixture = await open(UA.windows);
    expect(text(root(fixture))).not.toMatch(/desativ|deslig|desabilit/i);
  });
});

describe('install page on Android', () => {
  it('opens the system dialog with one button and says when it is done', async () => {
    const fixture = await open(UA.android);
    const prompt = await offerInstall(fixture, 'accepted');
    button(hero(fixture), 'Instalar')!.click();
    await fixture.whenStable();
    expect(prompt).toHaveBeenCalledOnce();
    expect(text(hero(fixture).querySelector('[role=status]'))).toContain(
      'Pronto. O UniOver já está na sua tela inicial.',
    );
    expect(button(hero(fixture), 'Instalar')).toBeUndefined();
    expect(link(hero(fixture), 'Abrir')?.getAttribute('href')).toBe('/');
  });

  it('shows the steps of the browser menu without the request, and after a refusal', async () => {
    const fixture = await open(UA.android);
    const steps = () => [...hero(fixture).querySelectorAll('.steps li')].map(text);
    const menu = ['Abra o menu do navegador', 'Escolha instalar ou adicionar à tela inicial'];
    expect(steps()).toEqual(menu);
    await offerInstall(fixture, 'dismissed');
    expect(steps()).toEqual([]);
    button(hero(fixture), 'Instalar')!.click();
    await fixture.whenStable();
    expect(steps()).toEqual(menu);
  });
});

describe('install page on iPhone', () => {
  const notice = 'Abra esta página no Safari para instalar.';

  it('teaches the three taps in Safari', async () => {
    const fixture = await open(UA.safari);
    expect(text(hero(fixture))).toContain('No iPhone a instalação é pelo Safari, em três toques.');
    expect([...hero(fixture).querySelectorAll('.steps li')].map(text)).toEqual([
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
    expect(text(hero(await open(ua)))).toContain(notice);
  });

  it('recognizes the installed app, only for the device in use', async () => {
    const fixture = await open(UA.safari, { env: { standalone: true } });
    expect(text(hero(fixture))).toContain('Já está instalado');
    expect(link(hero(fixture), 'Abrir')?.getAttribute('href')).toBe('/');
    expect(hero(fixture).querySelector('.steps')).toBeNull();
    expect(text(root(fixture).querySelector('.others'))).not.toContain('Já está instalado');
  });
});

describe('install page on a computer', () => {
  it('leads to the signed-in download on Windows and explains the unknown publisher', async () => {
    const fixture = await open(UA.windows);
    expect(link(hero(fixture), 'Baixar para Windows')?.getAttribute('href')).toBe('/conectar');
    expect(text(hero(fixture))).toContain('O programa deixa você controlar este PC pelo celular.');
    expect(text(hero(fixture))).toContain(
      'O Windows pode mostrar um aviso de editor desconhecido. Toque em Mais informações e depois em Executar assim mesmo.',
    );
    expect(root(fixture).querySelector('a[href$=".exe"]')).toBeNull();
  });

  it('keeps the download of the PC program next to the installed web app', async () => {
    const matchMedia = (query: string) => ({ matches: query === '(display-mode: standalone)' });
    const fixture = await open(UA.windows, { env: { matchMedia } });
    expect(link(hero(fixture), 'Baixar para Windows')).toBeDefined();
    expect(text(hero(fixture))).toContain('Já está instalado');
  });

  it('installs by button on the Mac only when the browser allows it', async () => {
    const fixture = await open(UA.mac);
    expect(text(hero(fixture))).toContain('Use o UniOver no Mac pelo navegador.');
    expect(text(hero(fixture))).toContain('No Safari: Arquivo > Adicionar ao Dock.');
    expect(text(hero(fixture))).toContain('Ainda não há programa para controlar o Mac.');
    expect(button(hero(fixture), 'Instalar pelo Chrome ou Edge')).toBeUndefined();
    const prompt = await offerInstall(fixture, 'accepted');
    button(hero(fixture), 'Instalar pelo Chrome ou Edge')!.click();
    await fixture.whenStable();
    expect(prompt).toHaveBeenCalledOnce();
    expect(text(hero(fixture))).toContain('Já está instalado');
  });
});
