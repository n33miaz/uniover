import { TestBed } from '@angular/core/testing';
import { ApiProblem } from '../../core/auth/api-problem';
import { AuthApi } from '../../core/auth/auth-api';
import { AuthService } from '../../core/auth/auth.service';
import { PasswordSection } from './password-section';

describe('PasswordSection', () => {
  const changePassword = vi.fn();
  const authorized = vi.fn((call: (token: string) => Promise<void>) => call('session-token'));

  beforeEach(() => {
    changePassword.mockReset().mockResolvedValue(undefined);
    authorized.mockClear();
    TestBed.configureTestingModule({
      providers: [
        { provide: AuthApi, useValue: { changePassword } },
        { provide: AuthService, useValue: { authorized } },
      ],
    });
  });

  function render() {
    const fixture = TestBed.createComponent(PasswordSection);
    fixture.detectChanges();
    return { fixture, root: fixture.nativeElement as HTMLElement };
  }

  function fill(root: HTMLElement, id: string, value: string) {
    const input = root.querySelector<HTMLInputElement>(`#${id}`)!;
    input.value = value;
    input.dispatchEvent(new Event('input'));
  }

  function submit(root: HTMLElement) {
    root
      .querySelector('form')!
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  }

  it('keeps the form folded until it is asked for', async () => {
    const { root } = await render();
    const fold = root.querySelector('details')!;
    expect(fold.open).toBe(false);
    expect(fold.querySelector('summary')?.textContent?.trim()).toBe('Trocar a Senha');
    expect(fold.contains(root.querySelector('#current-password'))).toBe(true);
    // The title right before the fold is what a link or a search result asks for.
    expect(fold.previousElementSibling?.id).toBe('password-title');
  });

  it('shows validation without sending the old password to an invalid request', async () => {
    const { fixture, root } = render();
    fill(root, 'current-password', 'old-password');
    fill(root, 'new-password', 'short');
    fill(root, 'confirm-password', 'wrong');
    submit(root);
    await fixture.whenStable();
    fixture.detectChanges();
    expect(root.textContent).toContain('pelo menos 10 caracteres');
    expect(root.textContent).toContain('não coincidem');
    expect(changePassword).not.toHaveBeenCalled();
  });

  it('changes the password once and clears all secret fields', async () => {
    const { fixture, root } = render();
    fill(root, 'current-password', 'old-password');
    fill(root, 'new-password', 'new-password-123');
    fill(root, 'confirm-password', 'new-password-123');
    submit(root);
    await fixture.whenStable();
    fixture.detectChanges();
    expect(changePassword).toHaveBeenCalledExactlyOnceWith(
      'session-token',
      'old-password',
      'new-password-123',
    );
    expect(root.textContent).toContain('outros acessos serão encerrados em até 10 minutos');
    for (const input of root.querySelectorAll<HTMLInputElement>('input'))
      expect(input.value).toBe('');
  });

  it('explains a wrong current password without clearing the fields', async () => {
    changePassword.mockRejectedValue(new ApiProblem(403, 'invalid-password', 'Senha incorreta'));
    const { fixture, root } = render();
    fill(root, 'current-password', 'old-password');
    fill(root, 'new-password', 'new-password-123');
    fill(root, 'confirm-password', 'new-password-123');
    submit(root);
    await fixture.whenStable();
    fixture.detectChanges();
    expect(root.querySelector('[role="alert"]')?.textContent).toContain(
      'senha atual está incorreta',
    );
    expect(root.querySelector<HTMLInputElement>('#new-password')?.value).toBe('new-password-123');
  });

  describe('with the authenticator on', () => {
    const required = () => new ApiProblem(428, 'second-factor-required', 'Informe o código');
    const code = (root: HTMLElement) => root.querySelector<HTMLInputElement>('#password-code');

    /** The page renders between the typing and the next click, as in the browser. */
    function typeCode(view: ReturnType<typeof render>, value: string) {
      fill(view.root, 'password-code', value);
      view.fixture.detectChanges();
    }

    async function send(view: ReturnType<typeof render>) {
      submit(view.root);
      await view.fixture.whenStable();
      view.fixture.detectChanges();
    }

    /** The first step: the passwords go alone and the API asks for the code. */
    async function askedForCode() {
      changePassword.mockRejectedValueOnce(required());
      const view = render();
      document.body.append(view.root);
      fill(view.root, 'current-password', 'old-password');
      fill(view.root, 'new-password', 'new-password-123');
      fill(view.root, 'confirm-password', 'new-password-123');
      expect(code(view.root)).toBeNull();
      await send(view);
      return view;
    }

    it('shows the code field with the focus and keeps what was typed', async () => {
      const { root } = await askedForCode();

      const input = code(root)!;
      expect(document.activeElement).toBe(input);
      expect(input.autocomplete).toBe('one-time-code');
      expect(input.getAttribute('inputmode')).toBe('numeric');
      expect(root.querySelector('label[for="password-code"]')?.textContent?.trim()).toBe(
        'Código do aplicativo autenticador',
      );
      expect(root.querySelector('[role="alert"]')).toBeNull();
      expect(root.querySelector<HTMLInputElement>('#current-password')?.value).toBe('old-password');
      expect(root.querySelector<HTMLInputElement>('#new-password')?.value).toBe('new-password-123');
      expect(root.querySelector<HTMLInputElement>('#confirm-password')?.value).toBe(
        'new-password-123',
      );
    });

    it('sends the code in the second step and goes back to the first one when it works', async () => {
      const view = await askedForCode();
      typeCode(view, '123 456');
      await send(view);

      expect(changePassword).toHaveBeenLastCalledWith(
        'session-token',
        'old-password',
        'new-password-123',
        '123456',
      );
      expect(view.root.querySelector('[role="status"]')?.textContent).toContain('Senha alterada');
      expect(code(view.root)).toBeNull();
    });

    it('asks for six digits before calling the API', async () => {
      const view = await askedForCode();
      typeCode(view, '12345');
      await send(view);

      expect(changePassword).toHaveBeenCalledTimes(1);
      expect(code(view.root)?.getAttribute('aria-invalid')).toBe('true');
      expect(view.root.querySelector('#password-code-error')?.textContent).toContain('6 dígitos');
    });

    it('sends a refused code only once, although the answer is a 401', async () => {
      const view = await askedForCode();
      // Like the real service: a 401 renews the session and repeats the call.
      authorized.mockImplementationOnce((call) => call('expired').catch(() => call('renewed')));
      changePassword.mockRejectedValue(new ApiProblem(401, 'second-factor-invalid', 'Inválido'));
      typeCode(view, '000000');
      await send(view);

      expect(changePassword).toHaveBeenCalledTimes(2);
      expect(code(view.root)?.value).toBe('');
      expect(document.activeElement).toBe(code(view.root));
      expect(view.root.querySelector('#password-code-error')?.textContent).toContain(
        'Código inválido ou já usado',
      );
      expect(view.root.querySelector<HTMLInputElement>('#new-password')?.value).toBe(
        'new-password-123',
      );
    });

    it('still lets the session renew when the 401 is about the session', async () => {
      const view = await askedForCode();
      authorized.mockImplementationOnce((call) => call('expired').catch(() => call('renewed')));
      changePassword.mockRejectedValueOnce(new ApiProblem(401, 'unauthenticated', 'Sessão'));
      typeCode(view, '123456');
      await send(view);

      expect(changePassword).toHaveBeenLastCalledWith(
        'renewed',
        'old-password',
        'new-password-123',
        '123456',
      );
      expect(view.root.textContent).toContain('Senha alterada');
    });

    it('takes a recovery code instead', async () => {
      const view = await askedForCode();
      typeCode(view, '123');
      view.root.querySelector<HTMLButtonElement>('.switch-code')!.click();
      await view.fixture.whenStable();
      view.fixture.detectChanges();

      const input = code(view.root)!;
      expect(input.value).toBe('');
      expect(document.activeElement).toBe(input);
      expect(input.getAttribute('inputmode')).toBeNull();
      expect(view.root.querySelector('label[for="password-code"]')?.textContent?.trim()).toBe(
        'Código de recuperação',
      );
      await send(view);
      expect(changePassword).toHaveBeenCalledTimes(1);

      typeCode(view, ' recovery-code-1 ');
      await send(view);
      expect(changePassword).toHaveBeenLastCalledWith(
        'session-token',
        'old-password',
        'new-password-123',
        'recovery-code-1',
      );
    });

    it('explains that the code could not be checked and keeps it', async () => {
      const view = await askedForCode();
      changePassword.mockRejectedValueOnce(new ApiProblem(503, '', 'Indisponível'));
      typeCode(view, '123456');
      await send(view);

      expect(view.root.querySelector('[role="alert"]')?.textContent).toContain(
        'Não foi possível conferir o código agora',
      );
      expect(code(view.root)?.value).toBe('123456');
    });
  });
});
