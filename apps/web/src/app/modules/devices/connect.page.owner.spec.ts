import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { AuthApi } from '../../core/auth/auth-api';
import { AuthService } from '../../core/auth/auth.service';
import { SessionState } from '../../core/session/session-state';
import { CONNECT_LINK_CONFIG, LEAVE_TO } from './connect-link';
import { ConnectPage } from './connect.page';
import { DevicesApi } from './devices-api';

const WINDOWS =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';
const MAC =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Safari/605.1.15';
const PROGRAM = `pc=47831.${'s'.repeat(32)}`;

@Component({ template: '' })
class Login {}

describe('ConnectPage, whose the computer will be', () => {
  const devices = {
    openConnectSession: vi.fn(),
    connectTicket: vi.fn(),
    connectStatus: vi.fn(),
    deny: vi.fn(),
  };
  const auth = {
    init: () => Promise.resolve(),
    authorized: (call: (token: string) => unknown) => call('token'),
    logout: vi.fn(),
    loginUrlTree: (next: string) =>
      TestBed.inject(Router).createUrlTree(['/entrar'], { queryParams: { next } }),
  };
  let held: ((status: unknown) => void)[] = [];

  beforeEach(() => {
    sessionStorage.clear();
    localStorage.clear();
    held = [];
    devices.openConnectSession.mockReset().mockImplementation(() =>
      Promise.resolve({
        id: `install-${devices.openConnectSession.mock.calls.length}`,
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      }),
    );
    devices.connectTicket.mockReset().mockResolvedValue({ ticket: 'bilhete', expiresIn: 60 });
    devices.connectStatus
      .mockReset()
      .mockImplementation(() => new Promise((reply) => held.push(reply)));
    devices.deny.mockReset().mockResolvedValue(undefined);
    auth.logout.mockReset().mockImplementation(async () => {
      TestBed.inject(SessionState).clear();
      await TestBed.inject(Router).navigateByUrl('/entrar', { replaceUrl: true });
      return true;
    });
    TestBed.configureTestingModule({
      providers: [
        provideRouter([
          { path: 'conectar', component: ConnectPage },
          { path: 'entrar', component: Login },
        ]),
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: AuthService, useValue: auth },
        { provide: AuthApi, useValue: { guests: () => Promise.resolve([]) } },
        { provide: DevicesApi, useValue: devices },
        { provide: CONNECT_LINK_CONFIG, useValue: { waitSeconds: 1, retryMs: 5 } },
        { provide: LEAVE_TO, useValue: () => undefined },
      ],
    });
    signIn('a', 'Ana');
  });
  afterEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    vi.restoreAllMocks();
  });

  function signIn(id: string, displayName: string, role: 'owner' | 'guest' = 'guest') {
    const session = TestBed.inject(SessionState);
    session.setToken('token', 600);
    session.setUser({
      id,
      email: `${id}@example.com`,
      displayName,
      role,
      permissions: ['module:pc'],
    });
  }

  async function open(url = '/conectar', userAgent = WINDOWS) {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(userAgent);
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl(url);
    await harness.fixture.whenStable();
    const el = () => harness.fixture.nativeElement as HTMLElement;
    const text = (selector: string) =>
      el().querySelector(selector)?.textContent?.replace(/\s+/g, ' ').trim();
    const click = async (selector: string) => {
      el().querySelector<HTMLElement>(selector)!.click();
      await harness.fixture.whenStable();
    };
    const settles = (check: () => void) =>
      vi.waitFor(() => {
        harness.detectChanges();
        check();
      });
    return { harness, el, text, click, settles };
  }

  it('names the account beside the download', async () => {
    const { el, text } = await open();
    expect(text('app-pc-owner')).toContain('Este computador será de Ana');
    expect(text('app-pc-owner')).toContain('a@example.com');
    expect(text('app-pc-owner .switch')).toBe('Não é você? Troque de conta');
    expect(el().querySelectorAll('.ui-btn.primary')).toHaveLength(1);
  });

  it('names the account in every step until the computer is connected', async () => {
    const { text, click } = await open();
    await click('button.have-file');
    expect(text('h1')).toBe('Abra o Arquivo');
    expect(text('app-pc-owner')).toContain('Este computador será de Ana');
    await click('button.next');
    expect(text('h1')).toBe('Instale o UniOver');
    expect(text('app-pc-owner')).toContain('Este computador será de Ana');
    // The program may already hold the account of this page: leaving it now would change nothing there.
    expect(text('app-pc-owner .switch')).toBeUndefined();
    await click('button.next');
    expect(text('h1')).toBe('Aprove Este Computador');
    expect(text('app-pc-owner .switch')).toBe('Não é você? Troque de conta');
    expect(text('.phone-account')).toBe('Pelo celular, vale a conta que está aberta nele.');
  });

  it('says whose it is and who can use it once it is connected', async () => {
    const { text, click, settles } = await open();
    await click('button.have-file');
    await settles(() => expect(held).toHaveLength(1));
    held[0]({ status: 'connected', computer: { id: 'pc-1', name: 'PC da Sala' } });
    await settles(() => expect(text('h1')).toBe('PC da Sala Está Conectado'));
    expect(text('app-pc-owner')).toContain('Este computador agora é de Ana');
    expect(text('app-pc-owner .access')).toBe(
      'Só esta conta e quem você incluir em Compartilhar, na tela Dispositivos, podem usar este computador.',
    );
    expect(text('app-pc-owner .switch')).toBeUndefined();
  });

  it('comes back to the same step with the typed code after changing the account', async () => {
    const { harness, el, text, click, settles } = await open();
    await click('button.have-file');
    await click('button.next');
    await click('button.next');
    await click('button.approve');
    const code = el().querySelector<HTMLInputElement>('#guest-pair-code')!;
    code.value = 'bcdf2345';
    code.dispatchEvent(new Event('input'));
    await click('app-guest-pair-sheet app-pc-owner .switch');
    const router = TestBed.inject(Router);
    await settles(() => expect(router.url).toBe('/entrar?next=%2Fconectar'));
    expect(auth.logout).toHaveBeenCalledOnce();
    // The code stays in memory: neither the address nor the storage has it.
    const stored = JSON.stringify([{ ...localStorage }, { ...sessionStorage }]);
    expect(stored.replace('-', '')).not.toMatch(/bcdf2345/i);

    signIn('b', 'Bruno');
    await harness.navigateByUrl('/conectar');
    await settles(() => expect(el().querySelector('#guest-pair-code')).not.toBeNull());
    expect(text('h1')).toBe('Aprove Este Computador');
    expect(el().querySelector<HTMLInputElement>('#guest-pair-code')!.value).toBe('BCDF-2345');
    expect(text('app-guest-pair-sheet app-pc-owner')).toContain('Este computador será de Bruno');
  });

  it('brings the code back to the sheet of an administrator too', async () => {
    const { harness, el, click, settles } = await open();
    await click('button.have-file');
    await click('button.next');
    await click('button.next');
    await click('button.approve');
    const code = el().querySelector<HTMLInputElement>('#guest-pair-code')!;
    code.value = 'bcdf2345';
    code.dispatchEvent(new Event('input'));
    await click('app-guest-pair-sheet app-pc-owner .switch');
    await settles(() => expect(TestBed.inject(Router).url).toContain('/entrar?next='));
    signIn('b', 'Bruno', 'owner');
    await harness.navigateByUrl('/conectar');
    await settles(() =>
      expect(el().querySelector<HTMLInputElement>('#pair-code')?.value).toBe('BCDF-2345'),
    );
  });

  it('keeps the program that waits when the account changes after a failed hand over', async () => {
    devices.connectTicket.mockRejectedValue(new Error('x'));
    const { text, click, settles } = await open(`/conectar#${PROGRAM}`);
    await settles(() => expect(text('.link-again')).toBe('Tentar de Novo'));
    expect(text('app-pc-owner')).toContain('Este computador será de Ana');
    await click('app-pc-owner .switch');
    await settles(() =>
      expect(TestBed.inject(Router).parseUrl(TestBed.inject(Router).url).queryParams).toEqual({
        next: `/conectar#${PROGRAM}`,
      }),
    );
  });

  it('after a refused code says so and keeps one way to start again', async () => {
    const { el, text, click, settles } = await open();
    await click('button.have-file');
    await click('button.next');
    await click('button.next');
    await click('button.approve');
    const code = el().querySelector<HTMLInputElement>('#guest-pair-code')!;
    code.value = 'bcdf2345';
    code.dispatchEvent(new Event('input'));
    await settles(() =>
      expect(el().querySelector('app-guest-pair-sheet .link')?.hasAttribute('disabled')).toBe(
        false,
      ),
    );
    await click('app-guest-pair-sheet .link');
    await settles(() => expect(el().textContent).toContain('Código recusado. Nada foi conectado.'));
    expect(el().querySelectorAll('.ui-btn.primary')).toHaveLength(1);
    expect(text('.ui-btn.primary')).toBe('Aprovar com o Código');
    await click('button.approve');
    expect(el().querySelector<HTMLInputElement>('#guest-pair-code')!.value).toBe('');
  });

  it('explains the Windows warning beside the download, before the click', async () => {
    const { el, text } = await open();
    expect(text('app-download-help summary')).toBe('Se o Windows Avisar');
    expect(el().querySelector('app-download-help details')?.hasAttribute('open')).toBe(false);
  });

  it('has no Windows warning on another system, even with the Windows file in view', async () => {
    const { el, click } = await open('/conectar', MAC);
    await click('.others button');
    expect(el().querySelector('a.download')).not.toBeNull();
    expect(el().querySelector('app-download-help')).toBeNull();
  });
});
