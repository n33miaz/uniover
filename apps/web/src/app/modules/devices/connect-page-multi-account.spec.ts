import { HttpErrorResponse, provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';
import { AuthService } from '../../core/auth/auth.service';
import { SessionState } from '../../core/session/session-state';
import { ConnectPage } from './connect.page';
import { CONNECT_VISIT_CONFIG, VISIT_KEY } from './connect-visit';
import { CONNECT_LINK_CONFIG, LEAVE_TO, SESSION_KEY } from './connect-link';
import { DevicesApi } from './devices-api';

const WINDOWS =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';

describe('ConnectPage', () => {
  const LOCAL = `pc=47831.${'s'.repeat(32)}`;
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
        { provide: CONNECT_VISIT_CONFIG, useValue: { noticeMs: 40, awayMs: 10, keepMs: 60_000 } },
      ],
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

  const h1 = (el: HTMLElement) => el.querySelector('h1')?.textContent?.trim();

  async function walk(page: Awaited<ReturnType<typeof render>>, clicks: number) {
    page.el.querySelector<HTMLButtonElement>('button.have-file')!.click();
    await page.fixture.whenStable();
    for (let i = 0; i < clicks; i++) {
      page.el.querySelector<HTMLButtonElement>('button.next')!.click();
      await page.fixture.whenStable();
    }
  }

  type Page = Awaited<ReturnType<typeof render>>;
  const button = (el: HTMLElement, text: string) =>
    Array.from(el.querySelectorAll('button')).find((b) => b.textContent?.trim() === text);

  async function until({ fixture }: Page, check: () => void) {
    await vi.waitFor(() => {
      fixture.detectChanges();
      check();
    });
  }

  const SALA = { id: 'pc-1', name: 'Computador da Sala' };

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
});
