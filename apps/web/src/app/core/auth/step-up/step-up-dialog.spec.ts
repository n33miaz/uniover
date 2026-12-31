import { ApplicationRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ApiProblem } from '../api-problem';
import { AuthApi } from '../auth-api';
import { AuthService } from '../auth.service';
import { actionLabel, actionTitle } from './step-up-dialog';
import { StepUpService } from './step-up.service';

describe('actionLabel', () => {
  it.each([
    ['devices.pair-approve', 'aprovar o pareamento de um aparelho'],
    ['devices.pc-power', 'desligar ou reiniciar o PC, ou encerrar a sessão do Windows'],
    ['identity.passkey-remove', 'remover uma passkey'],
    ['identity.guest-invite', 'criar um convite de convidado'],
    ['identity.password-change', 'trocar a senha'],
    ['tv.bind-agent', 'conectar um computador'],
    ['identity.permissions-change', 'mudar as permissões de uma pessoa'],
    ['identity.people-manager-change', 'mudar quem administra as pessoas'],
    ['identity.qr-login-approve', 'liberar a entrada de um computador'],
    ['devices.pc-unlock', 'liberar a tela de bloqueio de um computador'],
    ['devices.pc-prelogon', 'abrir a tela de entrada do Windows de um computador'],
    ['devices.pair-self', 'conectar o seu computador'],
    ['identity.system-settings-change', 'mudar as configurações do sistema'],
    ['identity.factor-manage', 'configurar o autenticador'],
    ['identity.password-recovery', 'recuperar a senha'],
  ])('names %s in plain words', (action, text) => {
    expect(actionLabel(action)).toBe(text);
  });

  it('falls back to a generic sentence for an action it does not know', () => {
    expect(actionLabel('outra.coisa')).toBe('fazer uma ação protegida');
    expect(actionLabel(null)).toBe('fazer uma ação protegida');
  });
});

describe('actionTitle', () => {
  it('says what is being confirmed when permissions change', () => {
    expect(actionTitle('identity.permissions-change')).toBe('Confirmar a Mudança de Permissões');
  });

  it.each(['identity.passkey-remove', 'identity.guest-invite', 'outra.coisa', null])(
    'keeps the usual title for %s',
    (action) => {
      expect(actionTitle(action)).toBe('Confirmar com Passkey');
    },
  );
});

describe('StepUpDialog inline passkey registration', () => {
  const api = {
    stepUpOptions: vi.fn(),
    stepUpComplete: vi.fn(),
    registrationOptions: vi.fn(),
    registrationComplete: vi.fn(),
  };
  const get = vi.fn();
  const create = vi.fn();

  function fakeCredential(): PublicKeyCredential {
    const buffer = (...values: number[]) => new Uint8Array(values).buffer;
    return {
      id: 'cred',
      rawId: buffer(1),
      type: 'public-key',
      response: {
        authenticatorData: buffer(2),
        clientDataJSON: buffer(3),
        signature: buffer(4),
        userHandle: null,
        attestationObject: buffer(5),
      },
      getClientExtensionResults: () => ({}),
    } as unknown as PublicKeyCredential;
  }

  beforeEach(() => {
    api.stepUpOptions
      .mockReset()
      .mockResolvedValue({ challengeId: 'c-1', options: { challenge: 'AQID', rpId: 'localhost' } });
    api.stepUpComplete.mockReset().mockResolvedValue({ action: 'tv.bind-agent', expiresAt: 'x' });
    api.registrationOptions.mockReset().mockResolvedValue({
      challengeId: 'reg-1',
      options: {
        challenge: 'AQID',
        rp: { name: 'UniOver' },
        user: { id: 'AQ', name: 'owner', displayName: 'Owner' },
      },
    });
    api.registrationComplete.mockReset().mockResolvedValue({});
    get.mockReset().mockResolvedValue(fakeCredential());
    create.mockReset().mockResolvedValue(fakeCredential());
    Object.defineProperty(window, 'PublicKeyCredential', { value: class {}, configurable: true });
    Object.defineProperty(navigator, 'credentials', { value: { get, create }, configurable: true });
    TestBed.configureTestingModule({
      providers: [
        { provide: AuthApi, useValue: api },
        {
          provide: AuthService,
          useValue: { authorized: (call: (token: string) => Promise<unknown>) => call('tok') },
        },
      ],
    });
  });

  afterEach(() => {
    delete (window as unknown as Record<string, unknown>)['PublicKeyCredential'];
    Object.defineProperty(navigator, 'credentials', { value: undefined, configurable: true });
    document.body.querySelectorAll('app-step-up-dialog').forEach((el) => el.remove());
  });

  const dialog = () => document.querySelector('app-step-up-dialog');
  const button = (label: string) =>
    Array.from(document.querySelectorAll<HTMLButtonElement>('app-step-up-dialog button')).find(
      (b) => b.textContent?.trim() === label,
    );

  it('registers a passkey inline when none exists and proceeds to confirm the pending pairing', async () => {
    api.stepUpOptions.mockRejectedValueOnce(new ApiProblem(404, 'no-passkey', 'x'));
    const stepUp = TestBed.inject(StepUpService);
    const pending = stepUp.confirm('tv.bind-agent');
    await TestBed.inject(ApplicationRef).whenStable();

    await vi.waitFor(() => expect(button('Cadastrar Passkey')).toBeTruthy());
    expect(dialog()?.textContent).toContain('Para conectar um computador');
    button('Cadastrar Passkey')!.click();

    const input = () => dialog()?.querySelector<HTMLInputElement>('#step-up-password');
    await vi.waitFor(() => expect(input()).toBeTruthy());
    expect(document.activeElement).toBe(input());

    input()!.value = 'secret-pass';
    input()!.dispatchEvent(new Event('input', { bubbles: true }));
    button('Cadastrar')!.click();

    await vi.waitFor(() => expect(button('Confirmar')?.disabled).toBe(false));
    expect(input()?.value ?? '').toBe('');
    button('Confirmar')!.click();
    await expect(pending).resolves.toBe(true);
  });

  it('returns to the dialog with the refusal reason without losing the pending action', async () => {
    api.stepUpOptions.mockRejectedValueOnce(new ApiProblem(404, 'no-passkey', 'x'));
    create.mockRejectedValueOnce(new DOMException('denied', 'NotAllowedError'));
    const stepUp = TestBed.inject(StepUpService);
    const pending = stepUp.confirm('tv.bind-agent');
    let settled = false;
    void pending.then(() => (settled = true));
    await TestBed.inject(ApplicationRef).whenStable();

    await vi.waitFor(() => expect(button('Cadastrar Passkey')).toBeTruthy());
    button('Cadastrar Passkey')!.click();
    const input = () => dialog()?.querySelector<HTMLInputElement>('#step-up-password');
    await vi.waitFor(() => expect(input()).toBeTruthy());
    input()!.value = 'secret-pass';
    button('Cadastrar')!.click();

    await vi.waitFor(() =>
      expect(dialog()?.querySelector('[role="alert"]')?.textContent).toContain(
        'O cadastro foi cancelado ou demorou demais.',
      ),
    );
    expect(settled).toBe(false);
    expect(button('Cadastrar Passkey')).toBeTruthy();

    stepUp.cancel();
    await expect(pending).resolves.toBe(false);
  });
});
