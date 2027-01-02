import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, provideRouter } from '@angular/router';
import { of } from 'rxjs';
import { AuthApi } from '../../core/auth/auth-api';
import { AuthService } from '../../core/auth/auth.service';
import { PasswordSection } from './password-section';
import { RecoveryCodeSection } from './recovery-code-section';
import { QrApprovalApi } from './qr-approval-api';
import { QrApprovalSection } from './qr-approval-section';
import { SecuritySection } from './security-section';
import { SecurityPage } from './security.page';
import { SessionsSection } from './sessions-section';
import { TotpSection } from './totp-section';

@Component({
  selector: 'app-password-section',
  template: `<div id="password-title"></div>`,
})
class PasswordStub {}
@Component({ selector: 'app-recovery-code-section', template: '' })
class RecoveryStub {}
@Component({ selector: 'app-totp-section', template: '' })
class TotpStub {}
@Component({ selector: 'app-sessions-section', template: '' })
class SessionsStub {}
@Component({ selector: 'app-security-section', template: '' })
class SecurityStub {}
@Component({ selector: 'app-qr-approval-section', template: '' })
class QrApprovalStub {}

const SECTIONS = [
  'app-sessions-section',
  'app-password-section',
  'app-recovery-code-section',
  'app-security-section',
  'app-totp-section',
  'app-qr-approval-section',
];
const SIRI_LINK = 'a[href="/ajustes/seguranca/siri"]';

describe('SecurityPage', () => {
  const api = {
    refresh: vi.fn(),
    me: vi.fn(),
    passkeys: vi.fn(),
    sessions: vi.fn(),
    totpStatus: vi.fn(),
  };
  const qrApproval = { get: vi.fn() };

  beforeEach(() => {
    localStorage.clear();
    for (const fn of Object.values(api)) fn.mockReset();
    api.refresh.mockResolvedValue({ accessToken: 't', expiresIn: 600 });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  function configure(options: { stubs?: boolean; fragment?: string | null } = {}) {
    const { stubs = true, fragment = null } = options;
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: AuthApi, useValue: api },
        { provide: QrApprovalApi, useValue: qrApproval },
        { provide: ActivatedRoute, useValue: { fragment: of(fragment) } },
      ],
    });
    if (stubs) {
      TestBed.overrideComponent(SecurityPage, {
        remove: {
          imports: [
            PasswordSection,
            RecoveryCodeSection,
            TotpSection,
            SessionsSection,
            SecuritySection,
            QrApprovalSection,
          ],
        },
        add: {
          imports: [
            PasswordStub,
            RecoveryStub,
            TotpStub,
            SessionsStub,
            SecurityStub,
            QrApprovalStub,
          ],
        },
      });
    }
  }

  async function render(role?: string) {
    api.me.mockResolvedValue({ id: '1', email: 'a@b.c', displayName: 'A', role });
    await TestBed.inject(AuthService).init();
    const fixture = TestBed.createComponent(SecurityPage);
    await fixture.whenStable();
    fixture.detectChanges();
    return { fixture, el: fixture.nativeElement as HTMLElement };
  }

  const sectionsOf = (el: HTMLElement) =>
    Array.from(el.querySelectorAll(':scope > *, :scope > .password > *'), (section) =>
      section.tagName.toLowerCase(),
    ).filter((tag) => tag.startsWith('app-'));

  it('shows the sections in order', async () => {
    configure();
    const { el } = await render('owner');
    expect(sectionsOf(el)).toEqual(SECTIONS);
  });

  it('gives the owner the Siri shortcuts row, with the admin mark', async () => {
    configure();
    const { el } = await render('owner');
    const link = el.querySelector(SIRI_LINK)!;
    expect(link.textContent).toContain('Atalhos da Siri');
    expect(link.querySelector('app-admin-mark')!.textContent).toContain('Admin');
  });

  it('treats an account without a role as the owner', async () => {
    configure();
    const { el } = await render();
    expect(el.querySelector(SIRI_LINK)).not.toBeNull();
  });

  it('hides the Siri row from a guest and keeps the personal sections', async () => {
    configure();
    const { el } = await render('guest');
    expect(el.querySelector(SIRI_LINK)).toBeNull();
    expect(sectionsOf(el)).toEqual(SECTIONS);
  });

  it('hides the Siri row while the role is unknown', () => {
    configure();
    const fixture = TestBed.createComponent(SecurityPage);
    fixture.detectChanges();
    expect((fixture.nativeElement as HTMLElement).querySelector(SIRI_LINK)).toBeNull();
  });

  it('focuses the title asked for by the address', async () => {
    vi.stubGlobal('ResizeObserver', undefined);
    configure({ fragment: 'password-title' });
    const { el } = await render('owner');
    TestBed.tick();
    expect(document.activeElement).toBe(el.querySelector('#password-title'));
  });

  it('keeps every section and the Siri row when loading fails', async () => {
    const failure = new Error('offline');
    api.passkeys.mockRejectedValue(failure);
    api.sessions.mockRejectedValue(failure);
    api.totpStatus.mockRejectedValue(failure);
    qrApproval.get.mockRejectedValue(failure);
    configure({ stubs: false });
    const { fixture, el } = await render('owner');
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(el.querySelectorAll('.failed [role="alert"]')).toHaveLength(4);
    });
    expect(sectionsOf(el)).toEqual(SECTIONS);
    expect(el.querySelector(SIRI_LINK)).not.toBeNull();
  });
});
