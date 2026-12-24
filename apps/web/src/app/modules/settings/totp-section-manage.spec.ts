import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ApiProblem, networkProblem } from '../../core/auth/api-problem';
import { AuthApi } from '../../core/auth/auth-api';
import { AuthService } from '../../core/auth/auth.service';
import { UnsavedWork } from '../../core/pwa/unsaved-work';
import { SessionState } from '../../core/session/session-state';
import { TotpSection } from './totp-section';
import { TotpManage } from './totp-section-manage';

const refused = (status: number, kind: string, code: string | null = null) =>
  new ApiProblem(status, kind, 'x', code);

describe('TotpManage', () => {
  const api = {
    totpStatus: vi.fn(),
    startTotp: vi.fn(),
    confirmTotp: vi.fn(),
    disableTotp: vi.fn(),
    renewRecoveryCodes: vi.fn(),
  };

  beforeEach(() => {
    for (const fn of Object.values(api)) fn.mockReset();
    api.totpStatus.mockResolvedValue({ active: true, available: true, recoveryCodesRemaining: 8 });
    api.startTotp.mockResolvedValue({
      provisioningUri: 'otpauth://totp/x?secret=NEW',
      expiresAt: new Date(Date.now() + 600_000).toISOString(),
    });
    api.confirmTotp.mockResolvedValue({ recoveryCodes: ['aaaa', 'bbbb'] });
    api.disableTotp.mockResolvedValue(undefined);
    api.renewRecoveryCodes.mockResolvedValue({ recoveryCodes: ['novo-1', 'novo-2', 'novo-3'] });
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

  let mounted: HTMLElement | null = null;
  afterEach(() => mounted?.remove());

  async function render() {
    const fixture = TestBed.createComponent(TotpSection);
    const el = fixture.nativeElement as HTMLElement;
    mounted = el;
    document.body.append(el);
    const settle = async () => {
      // Duas voltas: na troca de celular, desligar e pedir o QR são duas chamadas seguidas.
      for (let turn = 0; turn < 2; turn++) {
        fixture.detectChanges();
        await fixture.whenStable();
      }
      fixture.detectChanges();
    };
    await settle();
    const button = (text: string) =>
      Array.from(el.querySelectorAll('button')).find((b) => b.textContent?.trim() === text);
    return {
      el,
      button,
      settle,
      press: async (text: string) => {
        button(text)!.click();
        await settle();
      },
      fill: async (password: string, code: string) => {
        for (const [id, value] of [
          ['totp-manage-password', password],
          ['totp-manage-code', code],
        ]) {
          const input = el.querySelector<HTMLInputElement>(`#${id}`)!;
          input.value = value;
          input.dispatchEvent(new Event('input'));
        }
        el.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await settle();
      },
      alert: () => el.querySelector('[role="alert"]')?.textContent?.trim() ?? null,
    };
  }

  it('offers the three actions while the authenticator is on', async () => {
    const { el } = await render();
    expect(Array.from(el.querySelectorAll('button')).map((b) => b.textContent?.trim())).toEqual([
      'Trocar de Celular',
      'Gerar Novos Códigos',
      'Desativar',
    ]);
  });

  it.each([
    [0, true],
    [3, true],
    [4, false],
  ])('with %i codes left, the reminder to renew shows: %s', async (left, shown) => {
    api.totpStatus.mockResolvedValue({
      active: true,
      available: true,
      recoveryCodesRemaining: left,
    });
    const { el } = await render();
    expect(
      el.textContent?.includes('Restam poucos códigos de recuperação. Gere novos.') ?? false,
    ).toBe(shown);
  });

  it('takes the number that triggers the reminder as a parameter', async () => {
    const fixture = TestBed.createComponent(TotpManage);
    fixture.componentRef.setInput('remaining', 5);
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('.ui-notice')).toBeNull();
    fixture.componentRef.setInput('lowCodes', 5);
    fixture.detectChanges();
    expect(el.querySelector('.ui-notice')).not.toBeNull();
  });

  it.each([
    ['Trocar de Celular', 'Em seguida, você lê um QR com o celular novo'],
    ['Gerar Novos Códigos', 'Os códigos de recuperação de hoje param de valer na hora'],
    ['Desativar', 'A conta passa a entrar só com a senha'],
  ])('%s says what will happen, takes the focus and gives it back', async (name, effect) => {
    const { el, press, button } = await render();
    await press(name);
    const text = el.querySelector('#totp-manage-effect')!.textContent!.replace(/\s+/g, ' ');
    expect(text).toContain(effect);
    expect(document.activeElement?.id).toBe('totp-manage-password');

    await press('Cancelar');
    expect(el.querySelector('form')).toBeNull();
    expect(document.activeElement).toBe(button(name));
    expect(api.disableTotp).not.toHaveBeenCalled();
    expect(api.renewRecoveryCodes).not.toHaveBeenCalled();
  });

  it('turns the authenticator off and offers the activation again', async () => {
    const { el, press, fill } = await render();
    await press('Desativar');
    await fill('senha-atual', '123 456');

    expect(api.disableTotp).toHaveBeenCalledExactlyOnceWith('t', 'senha-atual', '123456');
    expect(el.querySelector('[role="status"]')!.textContent).toContain('Autenticador desativado');
    expect(el.querySelector('#totp-password')).not.toBeNull();
    expect(api.startTotp).not.toHaveBeenCalled();
    expect(document.activeElement?.id).toBe('totp-title');
  });

  it('shows the new codes once and holds the page while they are on screen', async () => {
    const { el, press, fill } = await render();
    await press('Gerar Novos Códigos');
    await fill('senha-atual', 'codigo-de-recuperacao');

    expect(api.renewRecoveryCodes).toHaveBeenCalledExactlyOnceWith(
      't',
      'senha-atual',
      'codigo-de-recuperacao',
    );
    expect(
      Array.from(el.querySelectorAll<HTMLInputElement>('.recovery-code')).map((i) => i.value),
    ).toEqual(['novo-1', 'novo-2', 'novo-3']);
    expect(el.querySelector('[role="status"]')!.textContent).toContain('os antigos não valem mais');
    expect(TestBed.inject(UnsavedWork).reasons()).toContain('secret');

    await press('Já Guardei os Códigos');
    expect(el.querySelector('.recovery-code')).toBeNull();
    expect(el.textContent).toContain('Restam 3 códigos');
    expect(TestBed.inject(UnsavedWork).reasons()).not.toContain('secret');
  });

  it('changes phones in one path: turn off, read the QR, confirm, keep the codes', async () => {
    const { el, press, fill, settle } = await render();
    await press('Trocar de Celular');
    await fill('senha-atual', '123456');

    expect(api.disableTotp).toHaveBeenCalledExactlyOnceWith('t', 'senha-atual', '123456');
    expect(api.startTotp).toHaveBeenCalledExactlyOnceWith('t', 'senha-atual');
    expect(el.querySelector('app-qr-code')).not.toBeNull();
    expect(el.querySelector('[role="status"]')!.textContent).toContain(
      'No celular novo, leia o QR',
    );

    const code = el.querySelector<HTMLInputElement>('#totp-code')!;
    code.value = '654321';
    code.dispatchEvent(new Event('input'));
    el.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    await settle();
    expect(el.querySelectorAll('.recovery-code')).toHaveLength(2);
    expect(el.querySelector('[role="status"]')!.textContent).toContain('Autenticador ativado');
    await press('Já Guardei os Códigos');
    expect(el.textContent).toContain('Trocar de Celular');
  });

  it('keeps the path open when the QR of the new phone does not come', async () => {
    api.startTotp.mockRejectedValueOnce(networkProblem());
    const { el, press, fill, alert } = await render();
    await press('Trocar de Celular');
    await fill('senha-atual', '123456');

    expect(el.querySelector('[role="status"]')!.textContent).toContain('Cadastre o celular novo');
    expect(alert()).toContain('Não foi possível iniciar o cadastro');
    expect(el.querySelector('#totp-password')).not.toBeNull();
  });

  it('asks for both fields before calling the API', async () => {
    const { press, fill, alert } = await render();
    await press('Desativar');
    await fill('', '123456');
    expect(alert()).toBe('Digite a senha atual.');
    expect(document.activeElement?.id).toBe('totp-manage-password');
    await fill('senha-atual', '  ');
    expect(alert()).toBe('Digite um código do aplicativo ou de recuperação.');
    expect(document.activeElement?.id).toBe('totp-manage-code');
    expect(api.disableTotp).not.toHaveBeenCalled();
  });

  it.each([
    [refused(403, 'invalid-password'), 'Senha incorreta.', 'totp-manage-password'],
    [
      refused(403, 'invalid-second-factor'),
      'Código inválido ou já usado. Digite outro.',
      'totp-manage-code',
    ],
    [refused(400, 'validation-failed'), 'Código inválido ou já usado.', 'totp-manage-code'],
    [refused(429, 'login-locked'), 'Muitas tentativas.', null],
    [refused(403, 'step-up-required', 'step_up_required'), 'Confirme com a passkey', null],
    [refused(503, ''), 'Não foi possível concluir agora.', null],
    [networkProblem(), 'Os códigos antigos podem ter parado de valer.', null],
  ])('announces the refusal %#, and keeps the form', async (problem, text, focused) => {
    api.renewRecoveryCodes.mockRejectedValue(problem);
    const { el, press, fill, alert } = await render();
    await press('Gerar Novos Códigos');
    await fill('senha-atual', '123456');

    expect(alert()).toContain(text);
    expect(el.querySelector('#totp-manage-title')).not.toBeNull();
    expect(el.querySelectorAll('[aria-invalid="true"]')).toHaveLength(focused ? 1 : 0);
    if (focused) expect(document.activeElement?.id).toBe(focused);
  });

  it.each(['Desativar', 'Trocar de Celular'])(
    'takes an authenticator that is already off as done: %s',
    async (name) => {
      api.disableTotp.mockRejectedValue(refused(409, ''));
      const { el, press, fill } = await render();
      await press(name);
      await fill('senha-atual', '123456');
      expect(el.querySelector('app-totp-manage')).toBeNull();
      expect(api.startTotp).toHaveBeenCalledTimes(name === 'Desativar' ? 0 : 1);
    },
  );
});
