import { HttpErrorResponse, provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { Component, output } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { ActivatedRoute, Router, convertToParamMap, provideRouter } from '@angular/router';
import { AuthService } from '../../core/auth/auth.service';
import { SessionState } from '../../core/session/session-state';
import { ConnectPage } from './connect.page';
import { CONNECT_VISIT_CONFIG, VISIT_KEY } from './connect-visit';
import { CONNECT_LINK_CONFIG, LEAVE_TO, SESSION_KEY } from './connect-link';
import { DevicesApi } from './devices-api';
import { INSTALLER_OFFER_PATH, InstallerOffers } from './installer-offer';
import { type PairOutcome, PairSheet } from './pair-sheet';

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
const EXE_URL = '/conectar/uniover.exe';
const CHECKSUM_URL =
  'https://github.com/n33miaz/uniover/releases/download/v0.89.0/uniover.exe.sha256';
const EXE_OFFER = {
  kind: 'exe',
  file: 'uniover.exe',
  url: EXE_URL,
  sha256: 'ab'.repeat(32),
  checksumUrl: CHECKSUM_URL,
} as const;

/** A folha de aprovar sem a tela dela: o teste escolhe a hora em que a API grava e a hora em que a folha termina. */
@Component({ selector: 'app-pair-sheet', template: '' })
class PairSheetStub {
  readonly done = output<PairOutcome>();
  readonly closed = output<void>();
}

describe('ConnectPage', () => {
  const auth = { init: vi.fn() };
  const devices = {
    openConnectSession: vi.fn(),
    connectTicket: vi.fn(),
    connectStatus: vi.fn(),
  };
  const later = () => new Date(Date.now() + 60_000).toISOString();
  /** As consultas que a API está segurando; `answer` responde a todas. */
  let held: ((status: unknown) => void)[] = [];
  const answer = (status: unknown) => held.splice(0).forEach((reply) => reply(status));
  let fragment: string | null = null;
  let query: Record<string, string> = {};
  let left: string[] = [];

  beforeEach(() => {
    sessionStorage.clear();
    localStorage.clear();
    held = [];
    left = [];
    fragment = null;
    query = {};
    auth.init.mockReset().mockResolvedValue(undefined);
    devices.openConnectSession
      .mockReset()
      .mockResolvedValue({ id: 'install-1', expiresAt: later() });
    devices.connectTicket.mockReset().mockResolvedValue({ ticket: 'bilhete', expiresIn: 60 });
    devices.connectStatus
      .mockReset()
      .mockImplementation(() => new Promise((reply) => held.push(reply)));
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: AuthService, useValue: auth },
        { provide: DevicesApi, useValue: devices },
        { provide: CONNECT_LINK_CONFIG, useValue: { waitSeconds: 1, retryMs: 5 } },
        { provide: LEAVE_TO, useValue: (url: string) => left.push(url) },
        {
          provide: ActivatedRoute,
          useFactory: () => ({ snapshot: { fragment, queryParamMap: convertToParamMap(query) } }),
        },
        {
          provide: CONNECT_VISIT_CONFIG,
          useValue: { noticeMs: 40, awayMs: 10, keepMs: 60_000 },
        },
      ],
    });
    TestBed.overrideComponent(ConnectPage, {
      remove: { imports: [PairSheet] },
      add: { imports: [PairSheetStub] },
    });
    signIn();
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

  function signIn(id = 'owner-1', role: 'guest' | 'owner' = 'owner', permissions = ['module:tv']) {
    TestBed.inject(SessionState).setToken('token', 600);
    TestBed.inject(SessionState).setUser({
      id,
      email: 'g@example.com',
      displayName: 'Raphael',
      role,
      permissions,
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
    expect(link.getAttribute('download')).toBe('uniover.exe');
    expect(texts(el, '.file')).toEqual(['uniover.exe · Windows 10 ou 11']);
    const [installed, check] = texts(el, 'details.more');
    expect(installed).toContain('uniover.exe');
    expect(installed).toContain('Aplicativos instalados, UniOver Agent.');
    expect(check).toContain('ab'.repeat(32));
    expect(check).toContain('Get-FileHash');
    expect(el.querySelector<HTMLAnchorElement>('details.more a.checksum')?.href).toBe(CHECKSUM_URL);
  });

  it('says how to remove an install that stopped at the QR step', async () => {
    const { el } = await render();
    const [installed] = texts(el, 'details.more');
    expect(installed).toContain(
      'Se a primeira instalação parar no QR, ele ainda não aparece nessa lista: abra o arquivo de novo e termine antes de remover.',
    );
  });

  it('does not promise the PC stays awake, since the power change can fail', async () => {
    const { el } = await render();
    const [installed] = texts(el, 'details.more');
    expect(installed).toContain('Tenta impedir que o PC suspenda na tomada (a tela ainda apaga).');
    expect(installed).not.toContain('o PC não entra em suspensão');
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
      expect(el.querySelector('app-connect-progress')).toBeNull();
      expect(el.querySelector('.unavailable')?.textContent).toContain(notice);
      expect(el.querySelector('.unavailable')?.textContent).toContain('Windows 10 ou 11');
      expect(el.querySelector('.address')?.textContent?.trim()).toBe(`${location.host}/conectar`);
    },
  );

  it('asks for the account before offering the download, and comes back here', async () => {
    TestBed.inject(SessionState).clear();
    const { el } = await render();
    expect(el.querySelector('a.download')).toBeNull();
    expect(el.querySelector('button.have-file')).toBeNull();
    const link = el.querySelector<HTMLAnchorElement>('a.sign-in')!;
    expect(link.textContent?.trim()).toBe('Entrar para Baixar');
    expect(link.getAttribute('href')).toBe('/entrar?next=%2Fconectar');
    expect(devices.openConnectSession).not.toHaveBeenCalled();
  });

  it('offers the download to any account, even one without device permissions', async () => {
    signIn('guest-2', 'guest', ['module:training']);
    const { el, fixture } = await render();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(el.querySelector('a.download')).not.toBeNull();
    });
    expect(el.textContent).not.toContain('quem administra');
  });

  it('with a session says who it is, keeps the download and hides the sign in', async () => {
    const { el, fixture } = await render();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(el.querySelector('.who')?.textContent).toContain('Você entrou como Raphael.');
    });
    expect(el.querySelector('a.download')).not.toBeNull();
    expect(el.querySelector('a.sign-in')).toBeNull();
  });

  const h1 = (el: HTMLElement) => el.querySelector('h1')?.textContent?.trim();
  const step = (el: HTMLElement) => texts(el, 'app-connect-progress .label')[0];
  /** Leva a página ao passo pedido pelos botões, como a pessoa faz. */
  async function walk(page: Awaited<ReturnType<typeof render>>, clicks: number) {
    page.el.querySelector<HTMLButtonElement>('button.have-file')!.click();
    await page.fixture.whenStable();
    for (let i = 0; i < clicks; i++) {
      page.el.querySelector<HTMLButtonElement>('button.next')!.click();
      await page.fixture.whenStable();
    }
  }

  async function leaveTab(ms: number) {
    const state = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    await new Promise((resolve) => setTimeout(resolve, ms));
    state.mockReturnValue('visible');
    document.dispatchEvent(new Event('visibilitychange'));
  }

  it('shows one step at a time, from the download to the approval', async () => {
    const page = await render();
    const { el, fixture } = page;
    expect(step(el)).toBe('Passo 1 de 6 · Abrir a Página');
    const link = el.querySelector<HTMLAnchorElement>('a.download')!;
    link.addEventListener('click', (event) => event.preventDefault());
    link.click();
    await fixture.whenStable();
    expect(step(el)).toBe('Passo 2 de 6 · Baixar');
    expect(h1(el)).toBe('Espere o Download');
    expect(document.activeElement).toBe(el.querySelector('h1'));
    expect(el.querySelector('.said')?.textContent).toContain('Download iniciado.');
    expect(el.querySelector('a.download')).toBeNull();
    expect(texts(el, 'summary')).toEqual(['O Chrome Avisou?']);

    const seen: unknown[] = [];
    for (let i = 0; i < 3; i++) {
      el.querySelector<HTMLButtonElement>('button.next')!.click();
      await fixture.whenStable();
      seen.push([step(el), h1(el)]);
      expect(el.querySelector('.said')).toBeNull();
    }
    expect(seen).toEqual([
      ['Passo 3 de 6 · Abrir o Arquivo', 'Abra o Arquivo'],
      ['Passo 4 de 6 · Instalar', 'Instale o UniOver'],
      ['Passo 5 de 6 · Aprovar', 'Aprove Este Computador'],
    ]);
  });

  it('keeps following the downloaded file when the offer changes after the click', async () => {
    const { el, fixture } = await render();
    const link = el.querySelector<HTMLAnchorElement>('a.download')!;
    link.addEventListener('click', (event) => event.preventDefault());
    link.click();
    await fixture.whenStable();
    // O site publica o instalador enquanto o download corre: os passos seguem o arquivo que a pessoa baixou.
    TestBed.inject(InstallerOffers).windows.set(EXE_OFFER);
    fixture.detectChanges();
    await fixture.whenStable();
    expect(h1(el)).toBe('Espere o Download');
    expect(el.querySelector('.todo')?.textContent).toContain('conectar-uniover.cmd');
    const again = el.querySelector<HTMLAnchorElement>('p.again a.text-link')!;
    expect(again.getAttribute('href')).toBe('/conectar/conectar-uniover.cmd');
    expect(again.getAttribute('download')).toBe('conectar-uniover.cmd');
  });

  it('moves on when the person comes back to the tab, but not after they chose to go back', async () => {
    const { el, fixture } = await render();
    const link = el.querySelector<HTMLAnchorElement>('a.download')!;
    link.addEventListener('click', (event) => event.preventDefault());
    link.click();
    await fixture.whenStable();
    await leaveTab(30);
    await fixture.whenStable();
    expect(h1(el)).toBe('Abra o Arquivo');
    el.querySelector<HTMLButtonElement>('button.go-back')!.click();
    await fixture.whenStable();
    await leaveTab(30);
    await fixture.whenStable();
    expect(h1(el)).toBe('Espere o Download');
  });

  it('keeps the step after a reload', async () => {
    const page = await render();
    await walk(page, 1);
    page.fixture.destroy();
    expect(h1((await render()).el)).toBe('Instale o UniOver');
    expect(sessionStorage.getItem(VISIT_KEY)).toContain('install');
  });

  it('opens at the file step when it arrives from the help of the connect sheet', async () => {
    query = { 'tenho-arquivo': '1' };
    const { el } = await render();
    expect(step(el)).toBe('Passo 3 de 6 · Abrir o Arquivo');
    expect(h1(el)).toBe('Abra o Arquivo');
    // Quem veio da folha já tem o arquivo: nem outro download, nem o primeiro passo de novo.
    expect(el.querySelector('a.download')).toBeNull();
    expect(el.querySelector('button.have-file')).toBeNull();
    expect(el.querySelector<HTMLButtonElement>('button.next')?.textContent?.trim()).toBe('Já Abri');
  });

  it('opens at the file step from the connect sheet after this tab already connected a computer', async () => {
    signIn();
    const now = Date.now();
    sessionStorage.setItem(
      VISIT_KEY,
      JSON.stringify({
        phase: 'connected',
        startedAt: now,
        userId: 'owner-1',
        pc: { id: 'pc-0', name: 'Sala' },
        seen: ['pc-0'],
        at: now,
      }),
    );
    query = { 'tenho-arquivo': '1' };
    const { el } = await render();
    // O computador anterior já terminou: o arquivo novo é de outro, e a página não volta a mostrar o antigo.
    expect(step(el)).toBe('Passo 3 de 6 · Abrir o Arquivo');
    expect(h1(el)).toBe('Abra o Arquivo');
  });

  it('keeps an installation under way when the connect sheet help arrives', async () => {
    signIn();
    const now = Date.now();
    sessionStorage.setItem(
      VISIT_KEY,
      JSON.stringify({
        phase: 'install',
        startedAt: now,
        userId: 'owner-1',
        pc: null,
        seen: [],
        at: now,
      }),
    );
    query = { 'tenho-arquivo': '1' };
    const { el } = await render();
    expect(step(el)).toMatch(/^Passo 4 de 6/);
  });

  it('drops the help entry from the address, so going back and reloading stays on step one', async () => {
    query = { 'tenho-arquivo': '1' };
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    const { el } = await render();
    expect(h1(el)).toBe('Abra o Arquivo');
    expect(navigate).toHaveBeenCalledWith(
      [],
      expect.objectContaining({
        queryParams: { 'tenho-arquivo': null },
        queryParamsHandling: 'merge',
        replaceUrl: true,
      }),
    );
  });

  it('ignores the help entry on a phone, where nothing is installed', async () => {
    query = { 'tenho-arquivo': '1' };
    const { el } = await render(IPHONE);
    expect(el.querySelector('h1')?.textContent?.trim()).toBe('Abra no Computador');
    expect(sessionStorage.getItem(VISIT_KEY) ?? '').not.toContain('"open"');
  });

  it('hides the sign in notice by itself and keeps it for screen readers', async () => {
    signIn();
    const page = await render();
    const { el, fixture } = page;
    await until(page, () => expect(el.querySelector('.who p')).not.toBeNull());
    const notice = el.querySelector('.who p')!;
    expect(notice.classList).not.toContain('ui-visually-hidden');
    await new Promise((resolve) => setTimeout(resolve, 300));
    fixture.detectChanges();
    expect(notice.classList).toContain('ui-visually-hidden');
    expect(notice.textContent).toContain('Você entrou como Raphael.');
  });

  it('names the account in the expired generic notice once the pending session is confirmed', async () => {
    vi.useFakeTimers();
    try {
      const session = TestBed.inject(SessionState);
      session.clear('unknown');
      session.setPending();
      vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(WINDOWS);
      const fixture = TestBed.createComponent(ConnectPage);
      const el = fixture.nativeElement as HTMLElement;

      // Small steps stop the clock as soon as the notice is drawn, well before it expires.
      for (let ms = 0; ms < 500 && !el.querySelector('.who p'); ms += 10)
        await vi.advanceTimersByTimeAsync(10);
      const notice = el.querySelector('.notices[role="status"] .who p')!;
      expect(notice.textContent?.trim()).toBe('Você entrou na sua conta.');
      expect(notice.classList).not.toContain('ui-visually-hidden');
      await vi.advanceTimersByTimeAsync(240);
      expect(notice.classList).toContain('ui-visually-hidden');

      signIn();
      await vi.advanceTimersByTimeAsync(20);

      expect(texts(el, '.notices .who p')).toEqual(['Você entrou como Raphael.']);
      expect(el.querySelector('.notices .who p')).toBe(notice);
      expect(notice.classList).toContain('ui-visually-hidden');
    } finally {
      vi.useRealTimers();
    }
  });

  it('puts every notice into a live region that was already on the page', async () => {
    signIn();
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(WINDOWS);
    const fixture = TestBed.createComponent(ConnectPage);
    const el = fixture.nativeElement as HTMLElement;
    await fixture.whenStable();
    const region = el.querySelector('.notices[role="status"]');
    expect(region).not.toBeNull();
    expect(el.querySelector('.who')).toBeNull();
    await until({ fixture, el }, () =>
      expect(region!.querySelector('.who')?.textContent).toContain('Você entrou como Raphael.'),
    );
    const link = el.querySelector<HTMLAnchorElement>('a.download')!;
    link.addEventListener('click', (event) => event.preventDefault());
    link.click();
    await fixture.whenStable();
    expect(region!.isConnected).toBe(true);
    expect(region!.querySelector('.said')?.textContent).toContain('Download iniciado.');
    expect(region!.querySelector('[role="status"]')).toBeNull();
  });

  type Page = Awaited<ReturnType<typeof render>>;
  const button = (el: HTMLElement, text: string) =>
    Array.from(el.querySelectorAll('button')).find((b) => b.textContent?.trim() === text);

  async function press({ el, fixture }: Page, text: string) {
    button(el, text)!.click();
    await fixture.whenStable();
  }

  async function until({ fixture }: Page, check: () => void) {
    await vi.waitFor(() => {
      fixture.detectChanges();
      check();
    });
  }

  const SALA = { id: 'pc-1', name: 'Computador da Sala' };
  const LOCAL = `pc=47831.${'s'.repeat(32)}`;

  it('turns into the connected state by itself, without asking whose computer it is', async () => {
    const page = await render();
    await walk(page, 2);
    await vi.waitFor(() =>
      expect(devices.connectStatus).toHaveBeenCalledWith(
        'install-1',
        expect.any(Number),
        expect.any(AbortSignal),
      ),
    );
    expect(button(page.el, 'É Este Computador')).toBeUndefined();
    answer({ status: 'connected', computer: SALA });
    await until(page, () => expect(h1(page.el)).toBe('Computador da Sala Está Conectado'));
    expect(devices.openConnectSession).toHaveBeenCalledTimes(1);
  });

  it('keeps following the same installation after a reload', async () => {
    const before = await render();
    await walk(before, 2);
    await vi.waitFor(() => expect(devices.connectStatus).toHaveBeenCalled());
    before.fixture.destroy();
    const after = await render();
    expect(h1(after.el)).toBe('Aprove Este Computador');
    await vi.waitFor(() => expect(devices.connectStatus.mock.calls.length).toBeGreaterThan(1));
    expect(devices.openConnectSession).toHaveBeenCalledTimes(1);
    answer({ status: 'connected', computer: SALA });
    await until(after, () => expect(h1(after.el)).toBe('Computador da Sala Está Conectado'));
  });

  it('starts another installation for the next computer', async () => {
    const page = await render();
    await walk(page, 2);
    await vi.waitFor(() => expect(devices.connectStatus).toHaveBeenCalled());
    answer({ status: 'connected', computer: SALA });
    await until(page, () => expect(button(page.el, 'Conectar Outro Computador')).toBeDefined());
    devices.openConnectSession.mockResolvedValue({ id: 'install-2', expiresAt: later() });
    devices.connectStatus.mockClear();
    await press(page, 'Conectar Outro Computador');
    await walk(page, 2);
    await vi.waitFor(() =>
      expect(devices.connectStatus).toHaveBeenCalledWith(
        'install-2',
        expect.any(Number),
        expect.any(AbortSignal),
      ),
    );
    expect(devices.connectStatus).not.toHaveBeenCalledWith(
      'install-1',
      expect.any(Number),
      expect.any(AbortSignal),
    );
  });

  it('starts another installation when the help of the connect sheet opens a new tab', async () => {
    // Outra aba: a instalação que já deu um computador continua no navegador, a fase da visita não.
    localStorage.setItem(
      SESSION_KEY,
      JSON.stringify({ id: 'install-0', userId: 'owner-1', expiresAt: later(), done: true }),
    );
    query = { 'tenho-arquivo': '1' };
    const page = await render();
    expect(h1(page.el)).toBe('Abra o Arquivo');
    page.el.querySelector<HTMLButtonElement>('button.next')!.click();
    await page.fixture.whenStable();
    await vi.waitFor(() =>
      expect(devices.connectStatus).toHaveBeenCalledWith(
        'install-1',
        expect.any(Number),
        expect.any(AbortSignal),
      ),
    );
    expect(devices.connectStatus).not.toHaveBeenCalledWith(
      'install-0',
      expect.any(Number),
      expect.any(AbortSignal),
    );
  });

  it('hands the account to the installer of this computer, and only to this computer', async () => {
    fragment = LOCAL;
    const { el } = await render();
    await vi.waitFor(() => expect(left).toHaveLength(1));
    const url = new URL(left[0]);
    expect(url.origin).toBe('http://127.0.0.1:47831');
    expect(url.pathname).toBe('/link');
    expect(url.searchParams.get('state')).toBe('s'.repeat(32));
    expect(url.searchParams.get('ticket')).toBe('bilhete');
    expect(el.textContent).not.toContain('Baixar para Windows');
  });

  it.each(['pc=80.' + 's'.repeat(32), 'pc=evil.example.' + 's'.repeat(32), 'pc=47831.x', 'x'])(
    'ignores a forged address (%s)',
    async (forged) => {
      fragment = forged;
      const { el } = await render();
      expect(el.querySelector('a.download')).not.toBeNull();
      expect(left).toEqual([]);
      expect(devices.connectTicket).not.toHaveBeenCalled();
    },
  );

  it('keeps the waiting installer across the sign in', async () => {
    TestBed.inject(SessionState).clear();
    fragment = LOCAL;
    const page = await render();
    const next = new URL(page.el.querySelector<HTMLAnchorElement>('a.sign-in')!.href).searchParams;
    expect(next.get('next')).toBe(`/conectar#${LOCAL}`);
    expect(left).toEqual([]);
    signIn();
    await vi.waitFor(() => expect(left).toHaveLength(1));
  });

  it('offers to try again when the account could not be handed over', async () => {
    fragment = LOCAL;
    devices.connectTicket.mockRejectedValueOnce(new Error('offline'));
    const page = await render();
    await until(page, () => expect(button(page.el, 'Tentar de Novo')).toBeDefined());
    await press(page, 'Tentar de Novo');
    await vi.waitFor(() => expect(left).toHaveLength(1));
  });

  it('asks again by itself after the connection drops', async () => {
    const page = await render();
    devices.connectStatus.mockRejectedValueOnce(new HttpErrorResponse({ status: 0 }));
    await walk(page, 2);
    await vi.waitFor(() => expect(devices.connectStatus.mock.calls.length).toBeGreaterThan(1));
    answer({ status: 'connected', computer: SALA });
    await until(page, () => expect(h1(page.el)).toBe('Computador da Sala Está Conectado'));
  });

  it('says when the installation expired and waits again when asked', async () => {
    const page = await render();
    await walk(page, 2);
    await vi.waitFor(() => expect(devices.connectStatus).toHaveBeenCalled());
    devices.openConnectSession.mockResolvedValue({ id: 'install-2', expiresAt: later() });
    answer({ status: 'expired' });
    await until(page, () => expect(button(page.el, 'Esperar de Novo')).toBeDefined());
    await press(page, 'Esperar de Novo');
    await vi.waitFor(() =>
      expect(devices.connectStatus).toHaveBeenCalledWith(
        'install-2',
        expect.any(Number),
        expect.any(AbortSignal),
      ),
    );
  });

  it('connects at once when the code is approved on this page', async () => {
    const page = await render();
    await walk(page, 2);
    await press(page, 'Aprovar com o Código');
    const sheet = page.fixture.debugElement.query(By.directive(PairSheetStub));
    (sheet.componentInstance as PairSheetStub).done.emit({
      kind: 'approved',
      name: SALA.name,
      pc: SALA,
    });
    await until(page, () => expect(h1(page.el)).toBe('Computador da Sala Está Conectado'));
  });

  it.each([
    [['module:tv'], true],
    [['module:pc'], false],
  ])('a guest with %j is asked for a TV name: %s', async (permissions, asked) => {
    signIn('guest-1', 'guest', permissions);
    const page = await render();
    await walk(page, 2);
    await press(page, 'Aprovar com o Código');
    expect(page.el.querySelector('app-guest-pair-sheet')).not.toBeNull();
    expect(page.el.querySelector('#guest-pair-name') !== null).toBe(asked);
  });

  it('says nothing was connected when a guest refuses the code', async () => {
    signIn('guest-1', 'guest');
    Object.assign(TestBed.inject(DevicesApi), { deny: vi.fn().mockResolvedValue(undefined) });
    const page = await render();
    await walk(page, 2);
    await press(page, 'Aprovar com o Código');
    const code = page.el.querySelector<HTMLInputElement>('#guest-pair-code')!;
    code.value = 'BCDF2345';
    code.dispatchEvent(new Event('input'));
    await page.fixture.whenStable();
    await press(page, 'Não fui eu');
    await until(page, () =>
      expect(page.el.textContent).toContain('Código recusado. Nada foi conectado.'),
    );
  });

  it('starts from zero when another account opens in the same tab', async () => {
    const page = await render();
    await walk(page, 2);
    signIn('owner-2', 'owner');
    await until(page, () => expect(h1(page.el)).toBe('Instale no Seu PC'));
  });

  it('ignores the late answer for the account that left the tab', async () => {
    const page = await render();
    await walk(page, 2);
    await vi.waitFor(() => expect(held.length).toBeGreaterThan(0));
    signIn('owner-2', 'owner');
    await until(page, () => expect(h1(page.el)).toBe('Instale no Seu PC'));
    answer({ status: 'connected', computer: SALA });
    // A resposta só é tratada depois das promessas pendentes.
    await new Promise((resolve) => setTimeout(resolve));
    await page.fixture.whenStable();
    expect(h1(page.el)).toBe('Instale no Seu PC');
    expect(page.el.textContent).not.toContain(SALA.name);
    expect(sessionStorage.getItem(VISIT_KEY)).not.toContain(SALA.id);
  });

  /** Cada chamada fica à espera, para o teste escolher a ordem das respostas. */
  function holdEach(mock: ReturnType<typeof vi.fn>) {
    const calls: { resolve: (value: unknown) => void; reject: (error: unknown) => void }[] = [];
    mock.mockImplementation(
      () => new Promise((resolve, reject) => calls.push({ resolve, reject })),
    );
    return calls;
  }

  async function settle({ fixture }: Page) {
    await new Promise((resolve) => setTimeout(resolve));
    await fixture.whenStable();
    fixture.detectChanges();
  }

  /** A conta `owner-1` abre a página vinda do instalador e o bilhete dela fica à espera. */
  async function handingOver() {
    fragment = LOCAL;
    const tickets = holdEach(devices.connectTicket);
    const page = await render();
    await vi.waitFor(() => expect(tickets).toHaveLength(1));
    devices.openConnectSession.mockResolvedValue({ id: 'install-2', expiresAt: later() });
    return { page, tickets };
  }

  it('drops the ticket that arrives after another account opens', async () => {
    const { page, tickets } = await handingOver();
    signIn('owner-2');
    await settle(page);
    tickets[0].resolve({ ticket: 'late' });
    await settle(page);
    expect(left).toEqual([]);
    expect(sessionStorage.getItem(VISIT_KEY) ?? '').not.toContain('install');
  });

  it('drops the ticket that arrives after signing out, and asks for the account', async () => {
    const { page, tickets } = await handingOver();
    TestBed.inject(SessionState).clear();
    await settle(page);
    expect(page.el.querySelector('a.sign-in')).not.toBeNull();
    tickets[0].resolve({ ticket: 'late' });
    await settle(page);
    expect(left).toEqual([]);
  });

  it('hands over the account that opened while the other one was still waiting', async () => {
    const { tickets } = await handingOver();
    signIn('owner-2');
    await vi.waitFor(() => expect(tickets).toHaveLength(2));
    expect(devices.connectTicket).toHaveBeenLastCalledWith('install-2');
    tickets[1].resolve({ ticket: 'second' });
    await vi.waitFor(() => expect(left).toHaveLength(1));
    expect(left[0]).toContain('ticket=second');
  });

  it('keeps linking when the attempt of the account that left fails', async () => {
    const { page, tickets } = await handingOver();
    signIn('owner-2');
    await vi.waitFor(() => expect(tickets).toHaveLength(2));
    tickets[0].reject(new Error('offline'));
    await settle(page);
    expect(page.el.textContent).toContain('Conectando este computador');
    expect(button(page.el, 'Tentar de Novo')).toBeUndefined();
  });

  it('takes the failure of one account off the screen when it signs out', async () => {
    fragment = LOCAL;
    devices.connectTicket.mockRejectedValueOnce(new Error('offline'));
    const page = await render();
    await until(page, () => expect(button(page.el, 'Tentar de Novo')).toBeDefined());
    TestBed.inject(SessionState).clear();
    await settle(page);
    expect(button(page.el, 'Tentar de Novo')).toBeUndefined();
    expect(page.el.querySelector('a.sign-in')).not.toBeNull();
  });

  it('opens no installation for the account that left when its ticket is refused', async () => {
    const { page, tickets } = await handingOver();
    signIn('owner-2');
    await vi.waitFor(() => expect(tickets).toHaveLength(2));
    tickets[0].reject(new HttpErrorResponse({ status: 404 }));
    await settle(page);
    expect(devices.openConnectSession).toHaveBeenCalledTimes(2);
    expect(localStorage.getItem(SESSION_KEY)).toContain('owner-2');
  });

  /** A instalação de `owner-1` fica à espera e `owner-2` começa a sua na mesma aba. */
  async function twoInstallations() {
    const opens = holdEach(devices.openConnectSession);
    const page = await render();
    await walk(page, 2);
    await vi.waitFor(() => expect(opens).toHaveLength(1));
    signIn('owner-2');
    await until(page, () => expect(h1(page.el)).toBe('Instale no Seu PC'));
    await walk(page, 2);
    await vi.waitFor(() => expect(opens).toHaveLength(2));
    return { page, opens };
  }

  it('gives each account its own installation and keeps the one of who is here', async () => {
    const { page, opens } = await twoInstallations();
    opens[1].resolve({ id: 'install-2', expiresAt: later() });
    await vi.waitFor(() =>
      expect(devices.connectStatus).toHaveBeenCalledWith(
        'install-2',
        expect.any(Number),
        expect.any(AbortSignal),
      ),
    );
    opens[0].resolve({ id: 'install-1', expiresAt: later() });
    await settle(page);
    expect(localStorage.getItem(SESSION_KEY)).toContain('install-2');
    expect(devices.connectStatus).not.toHaveBeenCalledWith(
      'install-1',
      expect.any(Number),
      expect.any(AbortSignal),
    );
  });

  it('still shares the pending installation after the other account gets its answer', async () => {
    const { page, opens } = await twoInstallations();
    opens[0].resolve({ id: 'install-1', expiresAt: later() });
    await settle(page);
    page.fixture.destroy();
    await settle(await render());
    expect(opens).toHaveLength(2);
  });

  it('does not stop the new account when the installation of the other one fails', async () => {
    const { page, opens } = await twoInstallations();
    opens[0].reject(new Error('offline'));
    await settle(page);
    opens[1].resolve({ id: 'install-2', expiresAt: later() });
    await vi.waitFor(() =>
      expect(devices.connectStatus).toHaveBeenCalledWith(
        'install-2',
        expect.any(Number),
        expect.any(AbortSignal),
      ),
    );
    await settle(page);
    expect(button(page.el, 'Esperar de Novo')).toBeUndefined();
  });

  const saved = (id: string) =>
    localStorage.setItem(
      SESSION_KEY,
      JSON.stringify({ id, userId: 'owner-1', expiresAt: later() }),
    );

  function connectedVisit() {
    const now = Date.now();
    sessionStorage.setItem(
      VISIT_KEY,
      JSON.stringify({
        phase: 'connected',
        startedAt: now,
        userId: 'owner-1',
        pc: SALA,
        seen: [SALA.id],
        at: now,
      }),
    );
  }

  it('asks about a new installation after the computer was approved by hand', async () => {
    const page = await render();
    await walk(page, 2);
    await vi.waitFor(() => expect(devices.connectStatus).toHaveBeenCalled());
    await press(page, 'Aprovar com o Código');
    const sheet = page.fixture.debugElement.query(By.directive(PairSheetStub));
    (sheet.componentInstance as PairSheetStub).done.emit({
      kind: 'approved',
      name: SALA.name,
      pc: SALA,
    });
    await until(page, () => expect(button(page.el, 'Conectar Outro Computador')).toBeDefined());
    devices.openConnectSession.mockResolvedValue({ id: 'install-2', expiresAt: later() });
    await press(page, 'Conectar Outro Computador');
    await walk(page, 2);
    await vi.waitFor(() =>
      expect(devices.connectStatus).toHaveBeenLastCalledWith(
        'install-2',
        expect.any(Number),
        expect.any(AbortSignal),
      ),
    );
  });

  it.each(['a.download', 'button.have-file'])(
    'does not reuse the installation of a closed tab when starting from %s',
    async (start) => {
      saved('install-0');
      const page = await render();
      const control = page.el.querySelector<HTMLElement>(start)!;
      control.addEventListener('click', (event) => event.preventDefault());
      control.click();
      await page.fixture.whenStable();
      await vi.waitFor(() =>
        expect(devices.connectStatus).toHaveBeenCalledWith(
          'install-1',
          expect.any(Number),
          expect.any(AbortSignal),
        ),
      );
      expect(devices.connectStatus).not.toHaveBeenCalledWith(
        'install-0',
        expect.any(Number),
        expect.any(AbortSignal),
      );
    },
  );

  it('lets the tab opened by the installer resume the installation under way', async () => {
    saved('install-0');
    fragment = LOCAL;
    await render();
    await vi.waitFor(() => expect(left).toHaveLength(1));
    expect(devices.connectTicket).toHaveBeenCalledWith('install-0');
    expect(devices.openConnectSession).not.toHaveBeenCalled();
  });

  it('hides the computer of the stored visit while the account is loading', async () => {
    connectedVisit();
    TestBed.inject(SessionState).clear('unknown');
    const page = await render();
    expect(page.el.textContent).not.toContain(SALA.name);
    expect(page.el.querySelector('app-connect-steps')).toBeNull();
    expect(page.el.querySelector('a.download')).toBeNull();
    TestBed.inject(SessionState).setPending();
    await settle(page);
    expect(page.el.textContent).not.toContain(SALA.name);
    expect(page.el.querySelector('a.download')).toBeNull();
    signIn();
    await until(page, () => expect(h1(page.el)).toBe('Computador da Sala Está Conectado'));
  });

  it('does not reopen the approval after signing out and back in', async () => {
    const page = await render();
    await walk(page, 2);
    await press(page, 'Aprovar com o Código');
    TestBed.inject(SessionState).clear();
    await settle(page);
    signIn();
    await settle(page);
    expect(page.el.querySelector('app-pair-sheet')).toBeNull();
  });

  it('takes the notice of the account off the screen when it signs out', async () => {
    const page = await render();
    const link = page.el.querySelector<HTMLAnchorElement>('a.download')!;
    link.addEventListener('click', (event) => event.preventDefault());
    link.click();
    await page.fixture.whenStable();
    expect(page.el.querySelector('.said')).not.toBeNull();
    TestBed.inject(SessionState).clear();
    await settle(page);
    expect(page.el.querySelector('.said')).toBeNull();
  });

  it('cancels the pending question when the page is left', async () => {
    const page = await render();
    await walk(page, 2);
    await vi.waitFor(() => expect(devices.connectStatus).toHaveBeenCalled());
    // Um passo não é sair: a consulta continua a mesma.
    await press(page, 'Voltar');
    expect(devices.connectStatus).toHaveBeenCalledTimes(1);
    const signal = devices.connectStatus.mock.calls[0][2] as AbortSignal | undefined;
    expect(signal?.aborted).toBe(false);
    page.fixture.destroy();
    expect(signal?.aborted).toBe(true);
  });

  it('announces the end of the wait in a region that was already on the page', async () => {
    const page = await render();
    await walk(page, 2);
    await vi.waitFor(() => expect(devices.connectStatus).toHaveBeenCalled());
    const region = page.el.querySelector('.stopped-status[role="status"]');
    expect(region).not.toBeNull();
    expect(region!.textContent?.trim()).toBe('');
    answer({ status: 'expired' });
    await until(page, () => expect(region!.textContent).toContain('parou de esperar'));
  });

  it('announces the hand over in a region that was already on the page', async () => {
    fragment = LOCAL;
    TestBed.inject(SessionState).clear('unknown');
    holdEach(devices.connectTicket);
    const page = await render();
    const region = page.el.querySelector('.link-status[role="status"]');
    expect(region).not.toBeNull();
    expect(region!.textContent?.trim()).toBe('');
    signIn();
    await until(page, () => expect(region!.textContent).toContain('Conectando este computador'));
  });

  it('opens the approval with the code here, only for an account that may approve', async () => {
    const page = await render();
    await walk(page, 2);
    TestBed.inject(SessionState).clear();
    await page.fixture.whenStable();
    expect(page.el.querySelector('button.approve')).toBeNull();
    signIn();
    await page.fixture.whenStable();
    expect(page.el.querySelector('button.approve')?.textContent?.trim()).toBe(
      'Aprovar com o Código',
    );
  });

  it('on a phone sends the person to the computer, with the address to open there', async () => {
    const { el } = await render(IPHONE);
    expect(el.querySelector('h1')?.textContent?.trim()).toBe('Abra no Computador');
    expect(el.querySelector('a.download')).toBeNull();
    expect(el.querySelector('app-connect-progress')).toBeNull();
    expect(el.querySelector('.others')).toBeNull();
    expect(el.querySelector('.not-windows')?.textContent).toContain(
      'Abra esta página no computador com Windows que você quer conectar.',
    );
    expect(el.querySelector('.not-windows')?.textContent).toContain('aprova o computador pelo app');
    expect(el.querySelector('.address')?.textContent?.trim()).toBe(`${location.host}/conectar`);
  });

  it('keeps a space between the sentences of a step and of the notice', async () => {
    const { el, fixture } = await render();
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
