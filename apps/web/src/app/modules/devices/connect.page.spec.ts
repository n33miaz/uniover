import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { Component, output } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { provideRouter } from '@angular/router';
import { AuthService } from '../../core/auth/auth.service';
import { SessionState } from '../../core/session/session-state';
import { ConnectPage } from './connect.page';
import { CONNECT_VISIT_CONFIG, VISIT_KEY } from './connect-visit';
import { type ApprovedPc, DevicesApi } from './devices-api';
import { INSTALLER_OFFER_PATH, InstallerOffers } from './installer-offer';
import { type PairOutcome, PairSheet } from './pair-sheet';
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
  const devices = { list: vi.fn() };

  beforeEach(() => {
    sessionStorage.clear();
    auth.init.mockReset().mockResolvedValue(undefined);
    devices.list.mockReset().mockResolvedValue([]);
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: AuthService, useValue: auth },
        { provide: DevicesApi, useValue: devices },
        { provide: PC_WATCH_CONFIG, useValue: { intervalMs: 5, maxMs: 5_000 } },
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

  function signIn(id = 'guest-1', role: 'guest' | 'owner' = 'guest') {
    TestBed.inject(SessionState).setToken('token', 600);
    TestBed.inject(SessionState).setUser({
      id,
      email: 'g@example.com',
      displayName: 'Raphael',
      role,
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
    expect(link.getAttribute('download')).toBe('uniover.exe');
    expect(texts(el, '.file')).toEqual(['uniover.exe · Windows 10 ou 11']);
    const [installed, check] = texts(el, 'details.more');
    expect(installed).toContain('uniover.exe');
    expect(installed).toContain('Aplicativos instalados, UniOver Agent.');
    expect(check).toContain('ab'.repeat(32));
    expect(check).toContain('Get-FileHash');
    expect(el.querySelector<HTMLAnchorElement>('details.more a.checksum')?.href).toBe(
      CHECKSUM_URL,
    );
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

  it('with a session says who it is, keeps the download and hides the sign in', async () => {
    signIn();
    const page = await render();
    const { el } = page;
    await until(page, () =>
      expect(el.querySelector('.who')?.textContent).toContain('Você entrou como Raphael.'),
    );
    expect(el.querySelector('.login')).toBeNull();
    expect(el.querySelector('a.download')).not.toBeNull();
  });

  const h1 = (el: HTMLElement) => el.querySelector('h1')?.textContent?.trim();
  const step = (el: HTMLElement) => texts(el, 'app-connect-progress .label')[0];
  const pcRow = (over: object = {}) => ({
    id: 'pc-1',
    name: 'Computador da Sala',
    connected: true,
    revoked: false,
    createdAt: new Date(Date.now() + 1_000).toISOString(),
    ...over,
  });

  /** Leva a página ao passo pedido pelos botões, como a pessoa faz. */
  async function walk(page: Awaited<ReturnType<typeof render>>, clicks: number) {
    page.el.querySelector<HTMLButtonElement>('button.have-file')!.click();
    await page.fixture.whenStable();
    for (let i = 0; i < clicks; i++) {
      page.el.querySelector<HTMLButtonElement>('button.next')!.click();
      await page.fixture.whenStable();
    }
  }

  async function walkOn(page: Awaited<ReturnType<typeof render>>) {
    page.el.querySelector<HTMLButtonElement>('button.next')!.click();
    await page.fixture.whenStable();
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
    // Sem conta a página não vê a aprovação: a pessoa diz que aprovou e segue para entrar.
    el.querySelector<HTMLButtonElement>('button.next')!.click();
    await fixture.whenStable();
    expect(h1(el)).toBe('Falta Pouco');
    expect(devices.list).not.toHaveBeenCalled();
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

  /** Espera algumas consultas da vigia (5 ms cada). */
  async function polls({ fixture }: Page) {
    await new Promise((resolve) => setTimeout(resolve, 40));
    await fixture.whenStable();
  }

  async function until({ fixture }: Page, check: () => void) {
    await vi.waitFor(() => {
      fixture.detectChanges();
      check();
    });
  }

  const sheetOf = ({ fixture }: Page) =>
    fixture.debugElement.query(By.directive(PairSheetStub))?.componentInstance as
      PairSheetStub | undefined;

  /** Aprova na própria página; devolve quando a folha já avisou. */
  async function approveHere(page: Page, pc: ApprovedPc) {
    await press(page, 'Aprovar com o Código');
    sheetOf(page)!.done.emit({ kind: 'approved', name: pc.name, pc });
    await page.fixture.whenStable();
  }

  const SALA = { id: 'pc-1', name: 'Computador da Sala' };
  const QUARTO = { id: 'pc-2', name: 'PC do Quarto' };

  it('turns into the connected state by itself when the computer approved here connects', async () => {
    signIn('owner-1', 'owner');
    const page = await render();
    const { el } = page;
    await walk(page, 2);
    await approveHere(page, SALA);
    expect(h1(el)).toBe('Computador Aprovado');
    expect(el.querySelector('.lead')?.textContent).toContain('Computador da Sala');
    devices.list.mockResolvedValue([pcRow()]);
    await until(page, () => expect(h1(el)).toBe('Computador da Sala Está Conectado'));
    expect(step(el)).toBe('Passo 6 de 6 · Pronto');
    expect(el.querySelectorAll('.ui-btn.primary')).toHaveLength(1);
    expect(el.querySelector('a.devices')?.getAttribute('href')).toBe('/ajustes/dispositivos');

    await press(page, 'Conectar Outro Computador');
    await walk(page, 2);
    await polls(page);
    expect(h1(el)).toBe('Aprove Este Computador');
    expect(button(el, 'É Este Computador')).toBeUndefined();
  });

  it('never moves the steps or closes the sheet for a computer approved elsewhere', async () => {
    signIn('owner-1', 'owner');
    const page = await render();
    const { el } = page;
    await walk(page, 1);
    devices.list.mockResolvedValue([pcRow({ connected: false })]);
    await polls(page);
    expect(h1(el)).toBe('Instale o UniOver');
    await walkOn(page);
    await press(page, 'Aprovar com o Código');
    devices.list.mockResolvedValue([pcRow()]);
    await polls(page);
    expect(sheetOf(page)).toBeDefined();
    expect(h1(el)).toBe('Aprove Este Computador');
  });

  it.each([
    [false, 'Computador Aprovado'],
    [true, 'Computador da Sala Está Conectado'],
  ])(
    'lets the person confirm by name a computer approved on the phone (connected: %s)',
    async (connected, title) => {
      signIn('owner-1', 'owner');
      const page = await render();
      const { el } = page;
      await walk(page, 2);
      devices.list.mockResolvedValue([pcRow({ connected })]);
      await until(page, () => expect(button(el, 'É Este Computador')).toBeDefined());
      expect(h1(el)).toBe('Aprove Este Computador');
      expect(texts(el, 'app-connect-news p')[0]).toContain('Computador da Sala');
      await press(page, 'É Este Computador');
      expect(h1(el)).toBe(title);
      expect(document.activeElement).toBe(el.querySelector('h1'));
      devices.list.mockResolvedValue([pcRow()]);
      await until(page, () => expect(h1(el)).toBe('Computador da Sala Está Conectado'));
    },
  );

  it('always leaves a way out of the approved computer, also after a reload', async () => {
    signIn('owner-1', 'owner');
    let page = await render();
    await walk(page, 2);
    await approveHere(page, SALA);
    page.fixture.destroy();
    page = await render();
    expect(h1(page.el)).toBe('Computador Aprovado');
    await press(page, 'Voltar');
    expect(h1(page.el)).toBe('Aprove Este Computador');
    await approveHere(page, QUARTO);
    expect(page.el.querySelector('.lead')?.textContent).toContain('PC do Quarto');
    await press(page, 'Começar de Novo');
    expect(h1(page.el)).toBe('Instale no Seu PC');
  });

  it('keeps the sheet open while approving again, even if the first computer connects', async () => {
    signIn('owner-1', 'owner');
    const page = await render();
    await walk(page, 2);
    await approveHere(page, SALA);
    await press(page, 'Voltar');
    await press(page, 'Aprovar com o Código');
    devices.list.mockResolvedValue([pcRow()]);
    await polls(page);
    expect(sheetOf(page)).toBeDefined();
    sheetOf(page)!.closed.emit();
    await until(page, () => expect(h1(page.el)).toBe('Computador da Sala Está Conectado'));
  });

  it('accepts the computer of a redone pairing in place of the one approved here', async () => {
    signIn('owner-1', 'owner');
    const page = await render();
    await walk(page, 2);
    await approveHere(page, SALA);
    devices.list.mockResolvedValue([
      pcRow({ revoked: true }),
      pcRow({ ...QUARTO, connected: false }),
    ]);
    await until(page, () => expect(button(page.el, 'É Este Computador')).toBeDefined());
    expect(page.el.querySelector('.lead')?.textContent).toContain('Computador da Sala');
    await press(page, 'É Este Computador');
    expect(page.el.querySelector('.lead')?.textContent).toContain('PC do Quarto');
    devices.list.mockResolvedValue([pcRow(QUARTO)]);
    await until(page, () => expect(h1(page.el)).toBe('PC do Quarto Está Conectado'));
  });

  it('says when it stopped looking, without moving dots, and looks again when asked', async () => {
    TestBed.overrideProvider(PC_WATCH_CONFIG, { useValue: { intervalMs: 5, maxMs: 60 } });
    signIn('owner-1', 'owner');
    const page = await render();
    const { el } = page;
    await walk(page, 2);
    await approveHere(page, SALA);
    expect(el.querySelector('.waiting')).not.toBeNull();
    await until(page, () => expect(button(el, 'Procurar de Novo')).toBeDefined());
    expect(el.querySelector('.waiting')).toBeNull();
    expect(button(el, 'Voltar')).toBeDefined();
    const asked = devices.list.mock.calls.length;
    await polls(page);
    expect(devices.list).toHaveBeenCalledTimes(asked);
    devices.list.mockResolvedValue([pcRow()]);
    await press(page, 'Procurar de Novo');
    await until(page, () => expect(h1(el)).toBe('Computador da Sala Está Conectado'));
  });

  it('remembers the approval made here when an answer lands before the sheet is gone', async () => {
    signIn('owner-1', 'owner');
    const page = await render();
    const { el } = page;
    await walk(page, 2);
    await press(page, 'Aprovar com o Código');
    const sheet = sheetOf(page)!;
    // A API já gravou e o computador até se conectou, mas a folha ainda está descendo.
    devices.list.mockResolvedValue([pcRow()]);
    await polls(page);
    expect(sheetOf(page)).toBe(sheet);
    expect(el.querySelectorAll('app-connect-news p')).toHaveLength(0);
    devices.list.mockResolvedValue([pcRow({ connected: false }), pcRow(QUARTO)]);
    sheet.done.emit({ kind: 'approved', name: SALA.name, pc: SALA });
    await polls(page);
    expect(h1(el)).toBe('Computador Aprovado');
    expect(el.querySelector('.lead')?.textContent).toContain('Computador da Sala');
  });

  it('starts from zero when another account opens in the same tab', async () => {
    signIn('owner-1', 'owner');
    const page = await render();
    const { el, fixture } = page;
    await walk(page, 2);
    await approveHere(page, SALA);
    signIn('owner-2', 'owner');
    await fixture.whenStable();
    expect(h1(el)).toBe('Instale no Seu PC');
    expect(step(el)).toBe('Passo 1 de 6 · Abrir a Página');
    expect(sessionStorage.getItem(VISIT_KEY)).not.toContain('Computador da Sala');
  });

  it('keeps the download on screen when a computer appears before this visit started one', async () => {
    signIn();
    devices.list.mockResolvedValue([pcRow()]);
    const { el, fixture } = await render();
    await new Promise((resolve) => setTimeout(resolve, 40));
    fixture.detectChanges();
    expect(h1(el)).toBe('Instale no Seu PC');
    expect(devices.list).not.toHaveBeenCalled();
  });

  it('opens the approval with the code here, only for an account that may approve', async () => {
    const page = await render();
    await walk(page, 2);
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
