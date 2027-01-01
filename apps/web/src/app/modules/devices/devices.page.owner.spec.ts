import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { ApiProblem } from '../../core/auth/api-problem';
import { AuthApi } from '../../core/auth/auth-api';
import { AuthService } from '../../core/auth/auth.service';
import { SessionState } from '../../core/session/session-state';
import { DevicesApi } from './devices-api';
import { DevicesPage } from './devices.page';

const PAGE = '/ajustes/dispositivos';
const WINDOWS =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130.0 Safari/537.36';

@Component({ template: '' })
class Login {}

describe('DevicesPage, whose the computer will be', () => {
  const api = {
    list: vi.fn(),
    listOwn: vi.fn(),
    connectByCode: vi.fn(),
    undoConnect: vi.fn(),
    approveOwn: vi.fn(),
  };
  const auth = {
    authorized: (call: (token: string) => unknown) => call('token'),
    logout: vi.fn(),
    loginUrlTree: (next: string) =>
      TestBed.inject(Router).createUrlTree(['/entrar'], { queryParams: { next } }),
  };

  beforeEach(() => {
    localStorage.clear();
    api.list.mockReset().mockResolvedValue([]);
    api.listOwn.mockReset().mockResolvedValue([]);
    api.undoConnect.mockReset().mockResolvedValue(undefined);
    api.approveOwn.mockReset().mockResolvedValue({ id: 'pc-1', name: 'PC da Sala' });
    api.connectByCode
      .mockReset()
      .mockRejectedValue(new ApiProblem(409, 'pairing-confirmation-required', 'x'));
    auth.logout.mockReset().mockImplementation(async () => {
      TestBed.inject(SessionState).clear();
      await TestBed.inject(Router).navigateByUrl('/entrar', { replaceUrl: true });
      return true;
    });
    TestBed.configureTestingModule({
      providers: [
        provideRouter([
          { path: 'ajustes/dispositivos', component: DevicesPage },
          { path: 'entrar', component: Login },
        ]),
        { provide: DevicesApi, useValue: api },
        { provide: AuthService, useValue: auth },
        {
          provide: AuthApi,
          useValue: {
            guests: () => Promise.resolve([]),
            stepUpWithPassword: () => Promise.resolve({}),
          },
        },
      ],
    });
  });
  afterEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
  });

  function signIn(id: string, displayName: string, role: 'owner' | 'guest') {
    TestBed.inject(SessionState).setUser({
      id,
      email: `${id}@example.com`,
      displayName,
      role,
      permissions: ['module:pc'],
    });
  }

  async function open(url: string) {
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl(url);
    const el = () => harness.fixture.nativeElement as HTMLElement;
    const settles = (check: () => void) =>
      vi.waitFor(() => {
        harness.detectChanges();
        check();
      });
    const text = (selector: string) =>
      el().querySelector(selector)?.textContent?.replace(/\s+/g, ' ').trim();
    const click = (selector: string) => el().querySelector<HTMLElement>(selector)!.click();
    return { harness, el, settles, text, click };
  }

  it.each([
    ['guest', 'owner', '#guest-pair-code', '#pair-code'],
    ['owner', 'guest', '#pair-code', '#guest-pair-code'],
  ] as const)(
    'a %s who changes to a %s account finds the sheet again with the code',
    async (from, to, before, after) => {
      signIn('a', 'Ana', from);
      const { harness, el, settles, text, click } = await open(`${PAGE}?codigo=bcdf2345`);
      await settles(() => expect(el().querySelector(before)).not.toBeNull());
      expect(text('dialog app-pc-owner')).toContain('Este computador será de Ana');
      expect(text('dialog app-pc-owner')).toContain('a@example.com');
      const router = TestBed.inject(Router);
      await vi.waitFor(() => expect(router.url).toBe(PAGE));
      click('dialog app-pc-owner .switch');
      await settles(() => expect(router.url).toBe(`/entrar?next=${encodeURIComponent(PAGE)}`));

      signIn('b', 'Bruno', to);
      await harness.navigateByUrl(PAGE);
      await settles(() => expect(el().querySelector(after)).not.toBeNull());
      expect(el().querySelector<HTMLInputElement>(after)!.value).toBe('BCDF-2345');
      expect(text('dialog app-pc-owner')).toContain('Este computador será de Bruno');
      // Once: the next visit opens nothing.
      await harness.navigateByUrl('/entrar');
      await harness.navigateByUrl(PAGE);
      await harness.fixture.whenStable();
      expect(el().querySelector('dialog')).toBeNull();
    },
  );

  it('after the approval says whose it is and who can use it', async () => {
    signIn('a', 'Ana', 'guest');
    const { el, settles, text, click } = await open(`${PAGE}?codigo=bcdf2345`);
    await settles(() => expect(el().querySelector('#guest-pair-password')).not.toBeNull());
    const password = el().querySelector<HTMLInputElement>('#guest-pair-password')!;
    password.value = 'senha-de-teste';
    password.dispatchEvent(new Event('input'));
    await settles(() =>
      expect(el().querySelector<HTMLButtonElement>('[type="submit"]')!.disabled).toBe(false),
    );
    click('[type="submit"]');
    await settles(() => expect(text('app-pc-owner')).toContain('Este computador agora é de Ana'));
    expect(text('app-pc-owner .access')).toContain('Compartilhar');
  });

  it('an expired reading leads to the sheet for the code on the screen now', async () => {
    api.connectByCode.mockReset().mockRejectedValue(new ApiProblem(404, 'pairing-not-found', 'x'));
    signIn('a', 'Ana', 'guest');
    const { el, settles, click } = await open(`${PAGE}?codigo=bcdf2345`);
    await settles(() => expect(el().querySelector('app-scan-connect .again')).not.toBeNull());
    click('app-scan-connect .again');
    await settles(() => expect(el().querySelector('#guest-pair-code')).not.toBeNull());
    expect(el().querySelector<HTMLInputElement>('#guest-pair-code')!.value).toBe('');
    expect(el().querySelector('app-scan-connect')).toBeNull();
  });

  it('after the undo changes the account without bringing the spent code back', async () => {
    api.connectByCode.mockReset().mockResolvedValue({ id: 'pc-1', name: 'PC da Sala' });
    signIn('a', 'Ana', 'guest');
    const { harness, el, settles, click } = await open(`${PAGE}?codigo=bcdf2345`);
    await settles(() => expect(el().querySelector('button.undo')).not.toBeNull());
    click('button.undo');
    await settles(() => expect(el().querySelector('app-scan-connect .switch')).not.toBeNull());
    click('app-scan-connect .switch');
    await settles(() => expect(TestBed.inject(Router).url).toContain('/entrar?next='));
    signIn('b', 'Bruno', 'guest');
    await harness.navigateByUrl(PAGE);
    await harness.fixture.whenStable();
    expect(el().querySelector('dialog')).toBeNull();
  });

  it('comes back to the sheet of this PC after changing the account there', async () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(WINDOWS);
    signIn('a', 'Ana', 'owner');
    const { harness, settles, text, click } = await open(PAGE);
    click('.cta .primary');
    await settles(() => expect(text('app-connect-sheet app-pc-owner')).toContain('será de Ana'));
    click('app-connect-sheet app-pc-owner .switch');
    await settles(() => expect(TestBed.inject(Router).url).toContain('/entrar?next='));
    signIn('b', 'Bruno', 'owner');
    await harness.navigateByUrl(PAGE);
    await settles(() => expect(text('app-connect-sheet app-pc-owner')).toContain('será de Bruno'));
  });

  it('explains the Windows warning beside the download of a guest', async () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(WINDOWS);
    signIn('a', 'Ana', 'guest');
    const { text } = await open(PAGE);
    expect(text('app-download-help summary')).toBe('Se o Windows Avisar');
  });
});
