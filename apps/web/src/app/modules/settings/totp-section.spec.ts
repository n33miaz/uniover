import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { AuthApi } from '../../core/auth/auth-api';
import { AuthService } from '../../core/auth/auth.service';
import { UnsavedWork } from '../../core/pwa/unsaved-work';
import { SessionState } from '../../core/session/session-state';
import { TotpSection } from './totp-section';

describe('TotpSection', () => {
  const api = {
    totpStatus: vi.fn(),
    startTotp: vi.fn(),
    confirmTotp: vi.fn(),
  };

  beforeEach(() => {
    for (const fn of Object.values(api)) fn.mockReset();
    api.totpStatus.mockResolvedValue({ active: false, available: true, recoveryCodesRemaining: 0 });
    api.startTotp.mockResolvedValue({ provisioningUri: 'otpauth://totp/x?secret=ABC' });
    api.confirmTotp.mockResolvedValue({ recoveryCodes: ['aaaa-bbbb', 'cccc-dddd'] });
    TestBed.configureTestingModule({
      providers: [
        { provide: AuthApi, useValue: api },
        {
          provide: AuthService,
          useValue: { authorized: (call: (token: string) => unknown) => call('t') },
        },
        { provide: SessionState, useValue: { status: signal('authenticated') } },
      ],
    });
  });

  async function render() {
    const fixture = TestBed.createComponent(TotpSection);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    return { fixture, el: fixture.nativeElement as HTMLElement };
  }

  async function fill(
    fixture: Awaited<ReturnType<typeof render>>['fixture'],
    id: string,
    value: string,
  ) {
    const input = (fixture.nativeElement as HTMLElement).querySelector<HTMLInputElement>(`#${id}`)!;
    input.value = value;
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
  }

  async function submit(fixture: Awaited<ReturnType<typeof render>>['fixture']) {
    (fixture.nativeElement as HTMLElement)
      .querySelector('form')!
      .dispatchEvent(new Event('submit', { cancelable: true }));
    await fixture.whenStable();
    fixture.detectChanges();
  }

  it('holds automatic reloads and the return to the module start while the QR or the recovery codes are on screen', async () => {
    const unsaved = TestBed.inject(UnsavedWork);
    const { fixture, el } = await render();
    expect(unsaved.reasons()).not.toContain('secret');

    await fill(fixture, 'totp-password', 'senha-atual');
    await submit(fixture);
    expect(el.querySelector('app-qr-code')).not.toBeNull();
    expect(unsaved.reasons()).toContain('secret');
    expect(unsaved.needsConfirmation()).toBe(false);

    await fill(fixture, 'totp-code', '123456');
    await submit(fixture);
    expect(el.querySelectorAll('.recovery-code')).toHaveLength(2);
    expect(unsaved.reasons()).toContain('secret');

    el.querySelector<HTMLButtonElement>('button.secondary')!.click();
    fixture.detectChanges();
    expect(unsaved.reasons()).not.toContain('secret');
  });
});
