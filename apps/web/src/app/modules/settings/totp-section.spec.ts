import { WritableSignal, signal } from '@angular/core';
import { ApiProblem, networkProblem } from '../../core/auth/api-problem';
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

  let status: WritableSignal<string>;

  beforeEach(() => {
    for (const fn of Object.values(api)) fn.mockReset();
    api.totpStatus.mockResolvedValue({ active: false, available: true, recoveryCodesRemaining: 0 });
    api.startTotp.mockResolvedValue({
      provisioningUri: 'otpauth://totp/x?secret=ABC',
      expiresAt: new Date(Date.now() + 600_000).toISOString(),
    });
    api.confirmTotp.mockResolvedValue({ recoveryCodes: ['aaaa-bbbb', 'cccc-dddd'] });
    status = signal('authenticated');
    TestBed.configureTestingModule({
      providers: [
        { provide: AuthApi, useValue: api },
        {
          provide: AuthService,
          useValue: { authorized: (call: (token: string) => unknown) => call('t') },
        },
        { provide: SessionState, useValue: { status } },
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

  const restartButton = (el: HTMLElement) =>
    Array.from(el.querySelectorAll('button')).find(
      (button) => button.textContent?.trim() === 'Começar de Novo',
    );

  async function startSetup() {
    const view = await render();
    await fill(view.fixture, 'totp-password', 'senha-atual');
    await submit(view.fixture);
    return view;
  }

  it('lets the person start again when the setup expired', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    try {
      api.startTotp.mockResolvedValue({
        provisioningUri: 'otpauth://totp/x?secret=ABC',
        expiresAt: new Date(Date.now() + 600_000).toISOString(),
      });
      const fixture = TestBed.createComponent(TotpSection);
      const el = fixture.nativeElement as HTMLElement;
      const settle = async () => {
        await vi.advanceTimersByTimeAsync(0);
        fixture.detectChanges();
      };
      fixture.detectChanges();
      await settle();
      await fill(fixture, 'totp-password', 'senha-atual');
      el.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
      await settle();

      await vi.advanceTimersByTimeAsync(599_000);
      fixture.detectChanges();
      expect(restartButton(el)).toBeUndefined();

      await vi.advanceTimersByTimeAsync(1_000);
      fixture.detectChanges();
      restartButton(el)!.click();
      fixture.detectChanges();

      expect(el.querySelector('app-qr-code')).toBeNull();
      expect(el.querySelector('#totp-password')).not.toBeNull();
      expect(TestBed.inject(UnsavedWork).reasons()).not.toContain('secret');
    } finally {
      vi.useRealTimers();
    }
  });

  it('offers to start again after a refused code', async () => {
    api.confirmTotp.mockRejectedValue(new ApiProblem(400, '', 'x', null, null, null, {}));
    const { fixture, el } = await startSetup();
    expect(restartButton(el)).toBeUndefined();

    await fill(fixture, 'totp-code', '123456');
    await submit(fixture);
    restartButton(el)!.click();
    fixture.detectChanges();

    expect(el.querySelector('#totp-password')).not.toBeNull();
    expect(el.querySelector('[role="alert"]')).toBeNull();

    await fill(fixture, 'totp-password', 'senha-atual');
    await submit(fixture);
    expect(el.querySelector<HTMLInputElement>('#totp-code')!.value).toBe('');
    expect(restartButton(el)).toBeUndefined();
  });

  it('keeps the setup on screen when the code could not be sent', async () => {
    api.confirmTotp.mockRejectedValue(networkProblem());
    const { fixture, el } = await startSetup();

    await fill(fixture, 'totp-code', '123456');
    await submit(fixture);

    expect(el.querySelector('[role="alert"]')).not.toBeNull();
    expect(restartButton(el)).toBeUndefined();
  });

  it('says only that the check failed, never that the authenticator is unavailable, and checks again', async () => {
    api.totpStatus.mockRejectedValueOnce(networkProblem());
    const { fixture, el } = await render();
    expect(el.textContent).toContain('Não foi possível verificar o autenticador agora.');
    expect(el.textContent).not.toContain('ainda não está disponível');

    Array.from(el.querySelectorAll('button'))
      .find((button) => button.textContent?.trim() === 'Tentar de Novo')!
      .click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(el.querySelector('[role="alert"]')).toBeNull();
    expect(el.querySelector('#totp-password')).not.toBeNull();
  });

  it('keeps the QR on screen when the session is confirmed again and the status cannot be read', async () => {
    const { fixture, el } = await startSetup();
    api.totpStatus.mockRejectedValue(networkProblem());
    status.set('pending');
    fixture.detectChanges();
    status.set('authenticated');
    fixture.detectChanges();
    expect(el.querySelector('app-qr-code')).not.toBeNull();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(api.totpStatus).toHaveBeenCalledTimes(2);
    expect(el.querySelector('app-qr-code')).not.toBeNull();
  });
});
