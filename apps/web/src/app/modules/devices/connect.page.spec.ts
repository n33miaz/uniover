import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { AuthService } from '../../core/auth/auth.service';
import { SessionState } from '../../core/session/session-state';
import { ConnectPage } from './connect.page';
import { CONNECT_VISIT_CONFIG } from './connect-visit';
import { DevicesApi } from './devices-api';
import { INSTALLER_OFFER_PATH, InstallerOffers } from './installer-offer';
import { PC_WATCH_CONFIG } from './pc-watch';

const WINDOWS =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';
const IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Safari/604.1';
const MAC =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Safari/605.1.15';

const LINUX =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';
const ANDROID_TV =
  'Mozilla/5.0 (Linux; Android 11; Android TV) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';
const EXE_URL =
  'https://github.com/n33miaz/uniover/releases/latest/download/UniOver-Instalador.exe';
const EXE_OFFER = {
  kind: 'exe',
  file: 'UniOver-Instalador.exe',
  url: EXE_URL,
  sha256: 'ab'.repeat(32),
  checksumUrl: `${EXE_URL}.sha256`,
} as const;

describe('ConnectPage', () => {
  const auth = { init: vi.fn() };
  const devices = { list: vi.fn() };

  beforeEach(() => {
    auth.init.mockReset().mockResolvedValue(undefined);
    devices.list.mockReset().mockResolvedValue([]);
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: AuthService, useValue: auth },
        { provide: DevicesApi, useValue: devices },
        {
          provide: CONNECT_VISIT_CONFIG,
          useValue: { noticeMs: 40, awayMs: 10, keepMs: 60_000 },
        },
        { provide: PC_WATCH_CONFIG, useValue: { intervalMs: 5, maxMs: 5_000 } },
      ],
    });
  });
  afterEach(() => vi.restoreAllMocks());

  async function render(userAgent = WINDOWS) {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(userAgent);
    const fixture = TestBed.createComponent(ConnectPage);
    await fixture.whenStable();
    return { fixture, el: fixture.nativeElement as HTMLElement };
  }

  const texts = (el: HTMLElement, selector: string) =>
    Array.from(el.querySelectorAll(selector)).map((n) =>
      n.textContent?.replace(/\s+/g, ' ').trim(),
    );

  function signIn() {
    TestBed.inject(SessionState).setToken('token', 600);
    TestBed.inject(SessionState).setUser({
      id: 'guest-1',
      email: 'g@example.com',
      displayName: 'Raphael',
      role: 'guest',
      permissions: ['module:tv'],
    });
  }

  it('on Windows has one main action, the file name and the Windows versions, without the old lead', async () => {
    const { el } = await render();
    expect(el.querySelector('h1')?.textContent?.trim()).toBe('Instale no Seu PC');
    const link = el.querySelector<HTMLAnchorElement>('a.download')!;
    expect(link.textContent?.trim()).toBe('Baixar para Windows');
    expect(link.getAttribute('href')).toBe('/conectar/conectar-uniover.cmd');
    expect(link.getAttribute('download')).toBe('conectar-uniover.cmd');
    expect(el.querySelectorAll('.ui-btn.primary')).toHaveLength(1);
    expect(texts(el, '.file')).toEqual(['conectar-uniover.cmd · Windows 10 ou 11']);
    expect(el.textContent).not.toContain('pelo celular.');
    expect(el.querySelector('.lead')).toBeNull();
  });

  it('asks the site which file the release offers', async () => {
    await render();
    TestBed.inject(HttpTestingController).expectOne(INSTALLER_OFFER_PATH);
  });

  it('offers the installer with the guided steps and both program names when it is published', async () => {
    TestBed.inject(InstallerOffers).windows.set(EXE_OFFER);
    const { el } = await render();
    const link = el.querySelector<HTMLAnchorElement>('a.download')!;
    expect(link.getAttribute('href')).toBe(EXE_URL);
    expect(link.getAttribute('download')).toBe('UniOver-Instalador.exe');
    expect(texts(el, '.file')).toEqual(['UniOver-Instalador.exe · Windows 10 ou 11']);
    expect(texts(el, 'ol.steps > li .step-title')).toEqual([
      'Abra o arquivo baixado',
      'Siga a janela do UniOver',
      'Aponte o celular para o QR',
    ]);
    const [installed, check] = texts(el, 'details.more');
    expect(installed).toContain('uniover.exe');
    expect(installed).toContain('Aplicativos instalados, UniOver Agent.');
    expect(check).toContain('ab'.repeat(32));
    expect(check).toContain('Get-FileHash');
    expect(el.querySelector<HTMLAnchorElement>('details.more a.checksum')?.href).toBe(
      `${EXE_URL}.sha256`,
    );
  });

  it('with the connector script keeps the steps of a script: the Windows permission and the QR in the browser', async () => {
    const { el } = await render();
    expect(texts(el, 'ol.steps > li .step-title')).toEqual([
      'Abra o arquivo baixado',
      'Permita no Windows',
      'Aponte o celular para o QR',
    ]);
    const [, check] = texts(el, 'details.more');
    expect(check).toContain('Bloco de Notas');
    expect(el.textContent).not.toContain('uniover.exe');
  });

  it('keeps what will be installed and how to check the file one tap away', async () => {
    const { el } = await render();
    expect(texts(el, 'details.more > summary')).toEqual([
      'O Que Será Instalado',
      'Conferir o Arquivo',
    ]);
    for (const details of Array.from(el.querySelectorAll('details.more'))) {
      expect((details as HTMLDetailsElement).open).toBe(false);
    }
    const [installed] = texts(el, 'details.more');
    expect(installed).toContain('só para a sua conta do Windows');
    expect(installed).toContain('Aplicativos instalados');
    expect(el.textContent).not.toMatch(/código aberto/i);
  });

  it('shows the download help only after the download starts, for the file that was downloaded', async () => {
    const { el, fixture } = await render();
    expect(el.querySelector('app-download-help')).toBeNull();
    const link = el.querySelector<HTMLAnchorElement>('a.download')!;
    link.addEventListener('click', (event) => event.preventDefault());
    link.click();
    fixture.detectChanges();
    expect(el.querySelector('.said')?.textContent).toContain('Download iniciado.');
    expect(texts(el, 'app-download-help summary')).toEqual([
      'O Chrome Avisou?',
      'O Windows Avisou?',
    ]);
  });

  it('lists the other systems and shows each one with the same structure, without a fake download', async () => {
    const { el, fixture } = await render();
    expect(texts(el, '.others button')).toEqual(['Mac', 'Linux']);
    el.querySelectorAll<HTMLButtonElement>('.others button')[0].click();
    fixture.detectChanges();
    expect(el.querySelector('h1')?.textContent?.trim()).toBe('Instale no Seu Mac');
    expect(el.querySelector('a.download')).toBeNull();
    expect(el.querySelector('.unavailable')?.textContent).toContain(
      'Ainda não há programa para Mac.',
    );
    expect(texts(el, '.others button')).toEqual(['Windows', 'Linux']);
    el.querySelectorAll<HTMLButtonElement>('.others button')[0].click();
    fixture.detectChanges();
    expect(el.querySelector('a.download')).not.toBeNull();
  });

  it('moves keyboard focus to the page title after switching system', async () => {
    const { el, fixture } = await render();
    const button = el.querySelectorAll<HTMLButtonElement>('.others button')[0];
    button.focus();
    button.click();
    await fixture.whenStable();
    const title = el.querySelector('h1');
    expect(title?.textContent?.trim()).toBe('Instale no Seu Mac');
    expect(document.activeElement).toBe(title);
  });

  it.each([
    [MAC, 'Instale no Seu Mac', 'Ainda não há programa para Mac.'],
    [LINUX, 'Instale no Seu Computador', 'Ainda não há programa para Linux.'],
  ])(
    'on another computer starts at its own system and says plainly there is no program yet',
    async (ua, title, notice) => {
      const { el } = await render(ua);
      expect(el.querySelector('h1')?.textContent?.trim()).toBe(title);
      expect(el.querySelector('a.download')).toBeNull();
      expect(el.querySelector('ol.steps')).toBeNull();
      expect(el.querySelector('.unavailable')?.textContent).toContain(notice);
      expect(el.querySelector('.unavailable')?.textContent).toContain('Windows 10 ou 11');
      expect(el.querySelector('.address')?.textContent?.trim()).toBe(`${location.host}/conectar`);
    },
  );

  it('without a session offers to sign in and come back, besides the download without an account', async () => {
    const { el } = await render();
    expect(auth.init).toHaveBeenCalledOnce();
    expect(el.querySelector('.who')).toBeNull();
    expect(el.querySelector('a.download')).not.toBeNull();
    const login = el.querySelector<HTMLAnchorElement>('.login a')!;
    expect(login.textContent?.trim()).toBe('Entrar');
    expect(login.getAttribute('href')).toBe('/entrar?next=%2Fconectar');
    expect(devices.list).not.toHaveBeenCalled();
  });

  it('with a session says who it is in a region already on the page, keeps the download and hides the sign in', async () => {
    signIn();
    const { el, fixture } = await render();
    const region = el.querySelector('.notices[role="status"]');
    expect(region).not.toBeNull();
    expect(el.querySelector('.who')).toBeNull();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(region!.querySelector('.who')?.textContent).toContain('Você entrou como Raphael.');
    });
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(region!.querySelector('.who p')?.classList).toContain('ui-visually-hidden');
    });
    expect(el.querySelector('.login')).toBeNull();
    expect(el.querySelector('a.download')).not.toBeNull();
  });

  it('turns into the connected state only when the person confirms the new computer by name', async () => {
    signIn();
    devices.list.mockResolvedValueOnce([]).mockResolvedValue([
      {
        id: 'pc-1',
        name: 'Computador da Sala',
        connected: true,
        revoked: false,
        createdAt: new Date().toISOString(),
      },
    ]);
    const { el, fixture } = await render();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(el.querySelector('app-connect-news p')?.textContent).toContain('Computador da Sala');
    });
    expect(el.querySelector('h1')?.textContent?.trim()).toBe('Instale no Seu PC');
    expect(el.querySelector('a.download')).not.toBeNull();
    el.querySelector<HTMLButtonElement>('app-connect-news button')!.click();
    await fixture.whenStable();
    expect(el.querySelector('h1')?.textContent?.trim()).toBe('Computador da Sala Está Conectado');
    expect(document.activeElement).toBe(el.querySelector('h1'));
    expect(el.querySelector('app-connect-news p')).toBeNull();
    expect(el.querySelector('[role="status"].connected')?.textContent).toContain(
      'Computador da Sala',
    );
    expect(el.querySelector('a.download')).toBeNull();
    expect(el.querySelector<HTMLAnchorElement>('a.devices')?.getAttribute('href')).toBe(
      '/ajustes/dispositivos',
    );
  });

  it('says when it stopped looking for the computer and looks again when asked', async () => {
    TestBed.overrideProvider(PC_WATCH_CONFIG, { useValue: { intervalMs: 5, maxMs: 30 } });
    signIn();
    const { el, fixture } = await render();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(el.textContent).toContain('A página parou de procurar o computador.');
    });
    const asked = devices.list.mock.calls.length;
    el.querySelector<HTMLButtonElement>('app-connect-news button')!.click();
    await fixture.whenStable();
    expect(el.textContent).not.toContain('A página parou de procurar');
    expect(devices.list.mock.calls.length).toBeGreaterThan(asked);
  });

  it('on a phone sends the person to the computer, with the address to open there', async () => {
    const { el } = await render(IPHONE);
    expect(el.querySelector('h1')?.textContent?.trim()).toBe('Abra no Computador');
    expect(el.querySelector('a.download')).toBeNull();
    expect(el.querySelector('ol.steps')).toBeNull();
    expect(el.querySelector('.others')).toBeNull();
    expect(el.querySelector('.not-windows')?.textContent).toContain(
      'Abra esta página no computador com Windows que você quer conectar.',
    );
    expect(el.querySelector('.not-windows')?.textContent).toContain('aprova o computador pelo app');
    expect(el.querySelector('.address')?.textContent?.trim()).toBe(`${location.host}/conectar`);
  });

  it('keeps a space between the sentences of a step and of the notice', async () => {
    const { el, fixture } = await render();
    expect(texts(el, 'ol.steps .step-text').at(-1)).toContain('navegador. Use um celular');
    el.querySelector<HTMLButtonElement>('.others button')!.click();
    fixture.detectChanges();
    expect(texts(el, '.unavailable p')).toEqual([
      'Ainda não há programa para Mac. Por enquanto, o UniOver funciona em computadores com Windows 10 ou 11.',
    ]);
  });

  it('on a TV sends the person to the computer without calling the TV a phone', async () => {
    const { el } = await render(ANDROID_TV);
    expect(el.querySelector('h1')?.textContent?.trim()).toBe('Abra no Computador');
    expect(el.querySelector('a.download')).toBeNull();
    expect(el.querySelector('.not-windows')?.textContent).toContain(
      'Abra esta página no computador com Windows que você quer conectar.',
    );
    expect(el.querySelector('.not-windows')?.textContent).not.toContain('Neste celular');
    expect(el.querySelector('.address')?.textContent?.trim()).toBe(`${location.host}/conectar`);
  });

  it('copies the address and says so', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    const { el, fixture } = await render(IPHONE);
    const copy = el.querySelector<HTMLButtonElement>('button.copy')!;
    expect(copy.textContent?.trim()).toBe('Copiar Endereço');
    copy.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(writeText).toHaveBeenCalledWith(`${location.origin}/conectar`);
    expect(el.querySelector('.said')?.textContent).toContain('Endereço copiado.');
    Reflect.deleteProperty(navigator, 'clipboard');
  });
});
