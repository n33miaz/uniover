import { ApplicationRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { ApiProblem } from '../api-problem';
import { AuthApi } from '../auth-api';
import { AuthService } from '../auth.service';
import { UnsavedWork } from '../../pwa/unsaved-work';
import { SessionState } from '../../session/session-state';
import { GUEST_PASSKEY_ACTIONS, PEOPLE_MANAGER_ACTIONS } from './guest-passkey-actions';
import { StepUpService } from './step-up.service';

const OPTIONS = { challengeId: 'c-1', options: { challenge: 'AQID', rpId: 'localhost' } };
const REGISTRATION = {
  challengeId: 'registration',
  options: {
    challenge: 'AQID',
    rp: { name: 'UniOver' },
    user: { id: 'AQ', name: 'owner', displayName: 'Owner' },
  },
};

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

describe('StepUpService', () => {
  const api = {
    stepUpOptions: vi.fn(),
    stepUpComplete: vi.fn(),
    registrationOptions: vi.fn(),
    registrationComplete: vi.fn(),
  };
  const get = vi.fn();
  const create = vi.fn();

  beforeEach(() => {
    api.stepUpOptions.mockReset().mockResolvedValue(OPTIONS);
    api.stepUpComplete
      .mockReset()
      .mockResolvedValue({ action: 'identity.passkey-remove', expiresAt: 'x' });
    get.mockReset().mockResolvedValue(fakeCredential());
    create.mockReset().mockResolvedValue(fakeCredential());
    api.registrationOptions.mockReset().mockResolvedValue(REGISTRATION);
    api.registrationComplete.mockReset().mockResolvedValue({});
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
    localStorage.clear(); // a dica do papel de convidado não pode passar para o próximo teste
    delete (window as unknown as Record<string, unknown>)['PublicKeyCredential'];
    Object.defineProperty(navigator, 'credentials', { value: undefined, configurable: true });
    document.body.querySelectorAll('app-step-up-dialog').forEach((el) => el.remove());
  });

  const service = () => TestBed.inject(StepUpService);
  const stable = () => TestBed.inject(ApplicationRef).whenStable();
  const dialog = () => document.querySelector('app-step-up-dialog');
  const button = (label: string) =>
    Array.from(document.querySelectorAll<HTMLButtonElement>('app-step-up-dialog button')).find(
      (b) => b.textContent?.trim() === label,
    );

  async function open(action = 'identity.passkey-remove') {
    const result = service().confirm(action);
    await vi.waitFor(() => expect(service().phase()).not.toBe('preparing'));
    await stable();
    return result;
  }

  it('asks for the confirmation of one target, also when it waits for another dialog', async () => {
    const first = service().confirm('devices.pc-prelogon', 's1');
    const second = service().confirm('devices.pc-prelogon', 's2');
    await vi.waitFor(() => expect(button('Confirmar')?.disabled).toBe(false));
    expect(api.stepUpOptions.mock.calls).toEqual([['tok', 'devices.pc-prelogon', 's1']]);
    service().cancel();
    await expect(first).resolves.toBe(false);
    await vi.waitFor(() =>
      expect(api.stepUpOptions).toHaveBeenLastCalledWith('tok', 'devices.pc-prelogon', 's2'),
    );
    service().cancel();
    await expect(second).resolves.toBe(false);
  });

  describe('account that is not an administrator', () => {
    const asGuest = () =>
      TestBed.inject(SessionState).setUser({
        id: '2',
        email: 'a@b.c',
        displayName: 'Alice',
        role: 'guest',
      });

    it.each(GUEST_PASSKEY_ACTIONS)('opens the passkey confirmation for %s', async (action) => {
      asGuest();
      const result = open(action);
      await vi.waitFor(() => expect(button('Confirmar')?.disabled).toBe(false));
      expect(api.stepUpOptions).toHaveBeenCalledWith('tok', action);
      service().cancel();
      await result;
    });

    it.each(['devices.pair-self', 'identity.guest-invite', 'outra.coisa'])(
      'does not open the passkey for %s',
      async (action) => {
        asGuest();
        await expect(service().confirm(action)).resolves.toBe(false);
        expect(dialog()).toBeNull();
        expect(api.stepUpOptions).not.toHaveBeenCalled();
      },
    );

    describe('who administers people', () => {
      const asManager = () =>
        TestBed.inject(SessionState).setUser({
          id: '2',
          email: 'a@b.c',
          displayName: 'Alice',
          role: 'guest',
          manages: ['people'],
        });

      it.each(PEOPLE_MANAGER_ACTIONS)('confirms %s with the own passkey', async (action) => {
        asManager();
        const result = open(action);
        await vi.waitFor(() => expect(button('Confirmar')?.disabled).toBe(false));
        expect(api.stepUpOptions).toHaveBeenCalledWith('tok', action);
        service().cancel();
        await result;
      });

      it('never confirms who administers people', async () => {
        asManager();
        await expect(service().confirm('identity.people-manager-change')).resolves.toBe(false);
        expect(dialog()).toBeNull();
      });
    });

    it('leads to the passkey settings when there is no passkey', async () => {
      asGuest();
      const navigate = vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
      api.stepUpOptions.mockRejectedValue(new ApiProblem(409, 'no-passkey', 'x'));
      const result = open('devices.pc-unlock');
      await vi.waitFor(() => expect(button('Abrir Segurança')).toBeDefined());
      expect(dialog()!.textContent).toContain('Cadastre uma em Ajustes, Segurança.');
      expect(button('Cadastrar Passkey')).toBeUndefined();
      button('Abrir Segurança')!.click();
      await expect(result).resolves.toBe(false);
      expect(navigate).toHaveBeenCalledWith('/ajustes/seguranca');
    });
  });

  it('opens an accessible dialog with Cancelar and Confirmar and no close button', async () => {
    const result = open();
    await vi.waitFor(() => expect(button('Confirmar')?.disabled).toBe(false));
    const element = dialog()!.querySelector('dialog')!;
    expect(element.getAttribute('aria-labelledby')).toBe('step-up-title');
    expect(dialog()!.querySelector('#step-up-title')?.textContent).toBe('Confirmar com Passkey');
    expect(
      Array.from(dialog()!.querySelectorAll('button')).map((b) => b.textContent?.trim()),
    ).toEqual(['Cancelar', 'Confirmar']);
    expect(dialog()!.textContent).toContain('remover uma passkey');
    service().cancel();
    await result;
  });

  it('titles and words the dialog for a permissions change, asking the API for that very action', async () => {
    const result = open('identity.permissions-change');
    await vi.waitFor(() => expect(button('Confirmar')?.disabled).toBe(false));
    expect(dialog()!.querySelector('#step-up-title')?.textContent).toBe(
      'Confirmar a Mudança de Permissões',
    );
    expect(dialog()!.textContent).toContain('Para mudar as permissões de uma pessoa, confirme');
    expect(api.stepUpOptions).toHaveBeenCalledWith('tok', 'identity.permissions-change');
    service().cancel();
    await result;
  });

  it('fetches the challenge when the dialog opens, not when Confirmar is pressed', async () => {
    const result = open();
    await vi.waitFor(() =>
      expect(api.stepUpOptions).toHaveBeenCalledWith('tok', 'identity.passkey-remove'),
    );
    expect(get).not.toHaveBeenCalled();
    service().cancel();
    await result;
  });

  it('confirms with the passkey: get, then complete, then resolves true and removes the dialog', async () => {
    const result = open();
    await vi.waitFor(() => expect(button('Confirmar')?.disabled).toBe(false));
    button('Confirmar')!.click();
    await expect(result).resolves.toBe(true);
    expect(get).toHaveBeenCalledTimes(1);
    const request = get.mock.calls[0][0] as CredentialRequestOptions;
    expect(request.publicKey?.userVerification).toBe('required');
    expect(api.stepUpComplete).toHaveBeenCalledWith(
      'tok',
      'c-1',
      expect.objectContaining({ id: 'cred', rawId: 'AQ' }),
    );
    expect(dialog()).toBeNull();
  });

  it('Cancelar resolves false and removes the dialog', async () => {
    const result = open();
    await vi.waitFor(() => expect(button('Cancelar')).toBeTruthy());
    button('Cancelar')!.click();
    await expect(result).resolves.toBe(false);
    expect(dialog()).toBeNull();
    expect(api.stepUpComplete).not.toHaveBeenCalled();
  });

  it('Esc (the cancel event of the dialog) also resolves false', async () => {
    const result = open();
    await vi.waitFor(() => expect(dialog()?.querySelector('dialog')).toBeTruthy());
    dialog()!
      .querySelector('dialog')!
      .dispatchEvent(new Event('cancel', { cancelable: true }));
    await expect(result).resolves.toBe(false);
  });

  it('a touch that begins and ends on the backdrop also cancels the confirmation', async () => {
    const result = open();
    await vi.waitFor(() => expect(dialog()?.querySelector('dialog')).toBeTruthy());
    const sheet = dialog()!.querySelector<HTMLDialogElement>('dialog')!;
    await vi.waitFor(() => expect(sheet.open).toBe(true));
    Object.defineProperty(sheet, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({ left: 10, top: 10, right: 300, bottom: 500 }),
    });
    sheet.dispatchEvent(
      Object.assign(new MouseEvent('pointerdown', { button: 0, clientX: 0, clientY: 0 }), {
        isPrimary: true,
      }),
    );
    sheet.dispatchEvent(new MouseEvent('click', { clientX: 0, clientY: 0 }));

    await expect(result).resolves.toBe(false);
  });

  it('without WebAuthn shows a clear message, offers only Cancelar and never starts', async () => {
    delete (window as unknown as Record<string, unknown>)['PublicKeyCredential'];
    const result = service().confirm('identity.passkey-remove');
    await stable();
    await vi.waitFor(() => expect(dialog()?.textContent).toContain('não oferece passkeys'));
    expect(button('Confirmar')).toBeUndefined();
    expect(api.stepUpOptions).not.toHaveBeenCalled();
    button('Cancelar')!.click();
    await expect(result).resolves.toBe(false);
  });

  async function fillRegistration() {
    await vi.waitFor(() => expect(button('Cadastrar Passkey')).toBeTruthy());
    button('Cadastrar Passkey')!.click();
    const passwordField = () => dialog()?.querySelector<HTMLInputElement>('input[type="password"]');
    await vi.waitFor(() => expect(passwordField()).toBeTruthy());
    passwordField()!.value = 'test-password';
    passwordField()!.dispatchEvent(new Event('input', { bubbles: true }));
  }

  it('registers the first passkey and confirms the pending pairing in the same dialog', async () => {
    api.stepUpOptions.mockRejectedValueOnce(new ApiProblem(404, 'no-passkey', 'x'));
    const result = open('tv.bind-agent');
    await fillRegistration();
    expect(dialog()?.textContent).toContain('Para conectar um computador, confirme');
    expect(dialog()?.textContent).not.toContain('ligar um computador à TV');
    const originalDialog = dialog();
    button('Cadastrar')!.click();

    await vi.waitFor(() => expect(button('Confirmar')?.disabled).toBe(false));
    expect(dialog()).toBe(originalDialog);
    expect(api.registrationOptions).toHaveBeenCalledWith('tok', 'test-password');
    expect(create).toHaveBeenCalledTimes(1);
    expect(api.registrationComplete).toHaveBeenCalledWith(
      'tok',
      'registration',
      null,
      expect.objectContaining({ id: 'cred' }),
    );
    expect(api.stepUpOptions.mock.calls).toEqual([
      ['tok', 'tv.bind-agent'],
      ['tok', 'tv.bind-agent'],
    ]);
    expect(api.stepUpComplete).not.toHaveBeenCalled();
    button('Confirmar')!.click();
    await expect(result).resolves.toBe(true);
  });

  it.each([
    [
      new ApiProblem(400, 'passkey-registration-failed', 'x'),
      'O cadastro da passkey foi recusado.',
      'complete',
    ],
    [new ApiProblem(403, 'invalid-password', 'x'), 'Senha incorreta.', 'options'],
    [
      new DOMException('x', 'NotAllowedError'),
      'O cadastro foi cancelado ou demorou demais.',
      'create',
    ],
    [new DOMException('x', 'TimeoutError'), 'O tempo para cadastrar a passkey acabou.', 'create'],
  ])('keeps pairing pending after registration fails with %s', async (error, message, stage) => {
    api.stepUpOptions.mockRejectedValueOnce(new ApiProblem(404, 'no-passkey', 'x'));
    if (stage === 'options') api.registrationOptions.mockRejectedValueOnce(error);
    else if (stage === 'complete') api.registrationComplete.mockRejectedValueOnce(error);
    else create.mockRejectedValueOnce(error);
    const result = open('tv.bind-agent');
    const settled = vi.fn();
    void result.then(settled);
    await fillRegistration();
    button('Cadastrar')!.click();

    await vi.waitFor(() =>
      expect(dialog()?.querySelector('[role="alert"]')?.textContent).toContain(message),
    );
    expect(button('Cadastrar Passkey')).toBeTruthy();
    expect(dialog()?.querySelector('input[type="password"]')).toBeNull();
    expect(settled).not.toHaveBeenCalled();
    expect(api.stepUpOptions).toHaveBeenCalledTimes(1);
    expect(api.stepUpComplete).not.toHaveBeenCalled();

    await fillRegistration();
    button('Cadastrar')!.click();
    await vi.waitFor(() => expect(button('Confirmar')?.disabled).toBe(false));
    button('Confirmar')!.click();
    await expect(result).resolves.toBe(true);
  });

  it('cancelling the password form or pressing Esc while registering returns to the pending pairing', async () => {
    api.stepUpOptions.mockRejectedValueOnce(new ApiProblem(404, 'no-passkey', 'x'));
    const result = open('tv.bind-agent');
    await fillRegistration();
    button('Cancelar')!.click();

    await vi.waitFor(() => expect(button('Cadastrar Passkey')).toBeTruthy());
    expect(dialog()?.textContent).toContain('Cadastro cancelado.');
    expect(api.registrationOptions).not.toHaveBeenCalled();
    expect(service().action()).toBe('tv.bind-agent');

    let finishCreate!: (cred: PublicKeyCredential) => void;
    create.mockImplementationOnce(
      () => new Promise<PublicKeyCredential>((resolve) => (finishCreate = resolve)),
    );
    await fillRegistration();
    button('Cadastrar')!.click();
    await vi.waitFor(() => expect(service().phase()).toBe('registering'));

    dialog()!
      .querySelector('dialog')!
      .dispatchEvent(new Event('cancel', { cancelable: true }));
    await vi.waitFor(() => expect(dialog()?.textContent).toContain('Cadastro cancelado.'));
    expect(service().phase()).toBe('no-passkey');
    finishCreate(fakeCredential());
    await Promise.resolve();
    expect(api.registrationComplete).not.toHaveBeenCalled();

    service().cancel();
    await expect(result).resolves.toBe(false);
  });

  it('a cancelled authenticator prompt keeps the dialog open and allows another try', async () => {
    get.mockRejectedValueOnce(new DOMException('x', 'NotAllowedError'));
    const result = open();
    await vi.waitFor(() => expect(button('Confirmar')?.disabled).toBe(false));
    button('Confirmar')!.click();
    await vi.waitFor(() => expect(service().error()).toBe('cancelled'));
    await vi.waitFor(() => expect(service().phase()).toBe('ready'));
    await stable();
    expect(dialog()?.textContent).toContain('cancelada ou demorou demais');
    button('Confirmar')!.click();
    await expect(result).resolves.toBe(true);
    expect(get).toHaveBeenCalledTimes(2);
  });

  it('when the API refuses the passkey it fetches a fresh challenge for the next try', async () => {
    api.stepUpComplete.mockRejectedValueOnce(new ApiProblem(403, 'step-up-failed', 'x'));
    const result = open();
    await vi.waitFor(() => expect(button('Confirmar')?.disabled).toBe(false));
    button('Confirmar')!.click();
    await vi.waitFor(() => expect(service().error()).toBe('refused'));
    await vi.waitFor(() => expect(api.stepUpOptions).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(service().phase()).toBe('ready'));
    service().cancel();
    await result;
  });

  it('answers at once but lets the dialog go down before it leaves the page, then restores the focus and opens the next request', async () => {
    const opener = document.createElement('button');
    document.body.appendChild(opener);
    opener.focus();
    const first = open('identity.passkey-remove');
    await vi.waitFor(() => expect(button('Cancelar')).toBeTruthy());

    let end!: () => void;
    const finished = new Promise<void>((resolve) => (end = resolve));
    const sheet = dialog()!.querySelector('dialog')!;
    sheet.getAnimations = () =>
      [
        { finished, effect: { getComputedTiming: () => ({ iterations: 1 }) } },
      ] as unknown as Animation[];

    button('Cancelar')!.click();
    await expect(first).resolves.toBe(false); // quem pediu já tem a resposta
    expect(sheet.classList.contains('closing')).toBe(true);
    expect(dialog()).not.toBeNull(); // ainda descendo
    let gone = false;
    const left = service()
      .gone()
      .then(() => (gone = dialog() === null));
    await Promise.resolve();
    expect(gone).toBe(false);
    expect(service().action()).toBe('identity.passkey-remove'); // o texto não muda no meio da saída

    const second = service().confirm('devices.pair-approve');
    await Promise.resolve();
    expect(document.querySelectorAll('app-step-up-dialog')).toHaveLength(1); // não empilha

    end();
    await left;
    expect(gone).toBe(true);
    await vi.waitFor(() => expect(service().action()).toBe('devices.pair-approve'));
    expect(document.querySelectorAll('app-step-up-dialog')).toHaveLength(1);
    expect(document.activeElement).toBe(opener); // o segundo diálogo guarda o foco certo
    service().cancel();
    await expect(second).resolves.toBe(false);
    opener.remove();
  });

  it('a second request waits for the dialog already open instead of stacking another', async () => {
    const first = open('identity.passkey-remove');
    await vi.waitFor(() => expect(service().phase()).toBe('ready'));
    const second = service().confirm('devices.pair-approve');
    expect(document.querySelectorAll('app-step-up-dialog')).toHaveLength(1);
    service().cancel();
    await expect(first).resolves.toBe(false);
    await vi.waitFor(() => expect(service().action()).toBe('devices.pair-approve'));
    service().cancel();
    await expect(second).resolves.toBe(false);
  });

  describe('a request with a signal of its own', () => {
    it('leaves the screen when it is cancelled, and the next one opens', async () => {
      const own = new AbortController();
      const first = service().confirm('devices.pc-prelogon', 's1', own.signal);
      const second = service().confirm('devices.pair-self');
      expect(service().action()).toBe('devices.pc-prelogon');
      own.abort();
      await expect(first).resolves.toBe(false);
      await vi.waitFor(() => expect(service().action()).toBe('devices.pair-self'));
      service().cancel();
      await expect(second).resolves.toBe(false);
    });

    it('never appears when it is cancelled in the queue, and the one on the screen stays', async () => {
      const own = new AbortController();
      const first = service().confirm('devices.pair-self');
      const second = service().confirm('devices.pc-prelogon', 's1', own.signal);
      const third = service().confirm('devices.pc-power');
      own.abort();
      await vi.waitFor(() => expect(button('Confirmar')?.disabled).toBe(false));
      expect(service().action()).toBe('devices.pair-self');
      button('Confirmar')!.click();
      await expect(first).resolves.toBe(true);
      await expect(second).resolves.toBe(false);
      await vi.waitFor(() => expect(service().action()).toBe('devices.pc-power'));
      service().cancel();
      await expect(third).resolves.toBe(false);
      expect(api.stepUpOptions.mock.calls.map((call) => call[1])).toEqual([
        'devices.pair-self',
        'devices.pc-power',
      ]);
    });

    it('closes no other dialog when it is cancelled after its own answer', async () => {
      const own = new AbortController();
      const first = service().confirm('devices.pc-prelogon', 's1', own.signal);
      service().cancel();
      await expect(first).resolves.toBe(false);
      const second = service().confirm('devices.pair-self');
      await vi.waitFor(() => expect(service().action()).toBe('devices.pair-self'));
      own.abort();
      expect(dialog()).not.toBeNull();
      expect(service().action()).toBe('devices.pair-self');
      service().cancel();
      await expect(second).resolves.toBe(false);
    });
  });

  it('holds automatic reloads while the confirmation dialog is open', async () => {
    const unsaved = TestBed.inject(UnsavedWork);
    expect(unsaved.reasons()).not.toContain('secret');
    const result = open();
    await vi.waitFor(() => expect(unsaved.reasons()).toContain('secret'));
    service().cancel();
    await result;
    expect(unsaved.reasons()).not.toContain('secret');
  });

  describe('guards that return early when there is nothing to do', () => {
    it('submit returns at once when no confirmation is pending', async () => {
      await expect(service().submit()).resolves.toBeUndefined();
      expect(api.stepUpComplete).not.toHaveBeenCalled();
    });

    it('retry returns at once when not blocked', async () => {
      const result = open();
      await vi.waitFor(() => expect(service().phase()).toBe('ready'));
      api.stepUpOptions.mockClear();
      await service().retry();
      expect(api.stepUpOptions).not.toHaveBeenCalled();
      service().cancel();
      await result;
    });

    it('startRegistration returns at once when not in no-passkey phase', async () => {
      const result = open();
      await vi.waitFor(() => expect(service().phase()).toBe('ready'));
      service().startRegistration();
      expect(service().phase()).toBe('ready');
      service().cancel();
      await result;
    });

    it('cancelRegistration returns at once when not in registration phase', async () => {
      const result = open();
      await vi.waitFor(() => expect(service().phase()).toBe('ready'));
      service().cancelRegistration();
      expect(service().phase()).toBe('ready');
      service().cancel();
      await result;
    });

    it('register returns at once when not in registration phase', async () => {
      const result = open();
      await vi.waitFor(() => expect(service().phase()).toBe('ready'));
      await service().register('senha');
      expect(api.registrationOptions).not.toHaveBeenCalled();
      service().cancel();
      await result;
    });

    it('register returns at once without a password', async () => {
      api.stepUpOptions.mockRejectedValueOnce(new ApiProblem(404, 'no-passkey', 'x'));
      const result = open('tv.bind-agent');
      await fillRegistration();
      await service().register('');
      expect(api.registrationOptions).not.toHaveBeenCalled();
      service().cancel();
      await result;
    });

    it('cancel returns at once when no dialog is open', () => {
      expect(service().cancel()).toBeUndefined();
      expect(service().action()).toBeNull();
      expect(service().phase()).toBe('preparing');
    });
  });

  describe('registration error texts for uncovered error kinds', () => {
    it('rate-limited (429) shows the rate-limited message', async () => {
      api.stepUpOptions.mockRejectedValueOnce(new ApiProblem(404, 'no-passkey', 'x'));
      const result = open('tv.bind-agent');
      await fillRegistration();
      api.registrationOptions.mockRejectedValueOnce(new ApiProblem(429, 'x', 'Muitas tentativas'));
      button('Cadastrar')!.click();
      await vi.waitFor(() =>
        expect(dialog()?.querySelector('[role="alert"]')?.textContent).toContain(
          'Muitas tentativas seguidas',
        ),
      );
      service().cancel();
      await result;
    });

    it('network error shows the network message', async () => {
      api.stepUpOptions.mockRejectedValueOnce(new ApiProblem(404, 'no-passkey', 'x'));
      const result = open('tv.bind-agent');
      await fillRegistration();
      api.registrationOptions.mockRejectedValueOnce(new ApiProblem(0, 'network', 'Sem resposta'));
      button('Cadastrar')!.click();
      await vi.waitFor(() =>
        expect(dialog()?.querySelector('[role="alert"]')?.textContent).toContain('Sem conexão'),
      );
      service().cancel();
      await result;
    });

    it('unknown error shows the generic failed message', async () => {
      api.stepUpOptions.mockRejectedValueOnce(new ApiProblem(404, 'no-passkey', 'x'));
      const result = open('tv.bind-agent');
      await fillRegistration();
      api.registrationOptions.mockRejectedValueOnce(new Error('desconhecido'));
      button('Cadastrar')!.click();
      await vi.waitFor(() =>
        expect(dialog()?.querySelector('[role="alert"]')?.textContent).toContain(
          'Não foi possível cadastrar',
        ),
      );
      service().cancel();
      await result;
    });

    it('classify returns failed for an error that is neither network nor step-up-failed', async () => {
      api.stepUpComplete.mockRejectedValueOnce(new Error('desconhecido'));
      const result = open();
      await vi.waitFor(() => expect(button('Confirmar')?.disabled).toBe(false));
      button('Confirmar')!.click();
      await vi.waitFor(() => expect(service().error()).toBe('failed'));
      service().cancel();
      await result;
    });
  });
});
