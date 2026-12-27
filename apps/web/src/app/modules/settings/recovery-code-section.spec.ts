import { TestBed } from '@angular/core/testing';
import { ApiProblem } from '../../core/auth/api-problem';
import { AuthApi } from '../../core/auth/auth-api';
import { AuthService } from '../../core/auth/auth.service';
import { RecoveryCodeSection } from './recovery-code-section';

const CODE = 'synthetic-code';
const PASSWORD = 'new-password-123';

describe('RecoveryCodeSection', () => {
  const recoverPasswordWithCode = vi.fn();
  const logout = vi.fn();
  const authorized = (call: (token: string) => Promise<void>) => call('session-token');

  beforeEach(() => {
    recoverPasswordWithCode.mockReset().mockResolvedValue(undefined);
    logout.mockReset().mockResolvedValue(true);
    TestBed.configureTestingModule({
      providers: [
        { provide: AuthApi, useValue: { recoverPasswordWithCode } },
        { provide: AuthService, useValue: { authorized, logout } },
      ],
    });
  });

  function render(code = CODE, password = PASSWORD, confirmation = password) {
    const fixture = TestBed.createComponent(RecoveryCodeSection);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    const inputs = ['recovery-code', 'recovery-new-password', 'recovery-confirmation'].map((id) =>
      root.querySelector<HTMLInputElement>(`#${id}`)!,
    );
    [code, password, confirmation].forEach((value, index) => {
      inputs[index].value = value;
      inputs[index].dispatchEvent(new Event('input'));
    });
    fixture.detectChanges();

    const settle = async () => {
      await fixture.whenStable();
      fixture.detectChanges();
    };
    return {
      settle,
      button: root.querySelector<HTMLButtonElement>('button[type="submit"]')!,
      alert: () => root.querySelector('[role="alert"]')?.textContent?.trim(),
      values: () => inputs.map((input) => input.value),
      submit: async () => {
        const event = new Event('submit', { bubbles: true, cancelable: true });
        root.querySelector('form')!.dispatchEvent(event);
        await settle();
        return event;
      },
    };
  }

  it('changes the password with the trimmed code, clears the fields and signs out', async () => {
    const view = render(`  ${CODE} `);
    const event = await view.submit();

    expect(event.defaultPrevented).toBe(true);
    expect(recoverPasswordWithCode).toHaveBeenCalledExactlyOnceWith(
      'session-token',
      CODE,
      PASSWORD,
    );
    expect(logout).toHaveBeenCalledOnce();
    expect(view.values()).toEqual(['', '', '']);
    expect(view.alert()).toBeUndefined();
  });

  it.each([
    ['a blank code', '   ', PASSWORD, PASSWORD],
    ['a password of 9 characters', CODE, 'a'.repeat(9), 'a'.repeat(9)],
    ['a password of 257 characters', CODE, 'a'.repeat(257), 'a'.repeat(257)],
    ['a different confirmation', CODE, PASSWORD, `${PASSWORD}4`],
  ])('explains %s without calling the API', async (_label, code, password, confirmation) => {
    const view = render(code, password, confirmation);
    await view.submit();

    expect(view.alert()).toContain('Confira o código e as duas senhas');
    expect(recoverPasswordWithCode).not.toHaveBeenCalled();
    expect(logout).not.toHaveBeenCalled();
  });

  it.each([10, 256])('accepts a password of %i characters', async (length) => {
    const view = render(CODE, 'a'.repeat(length));
    await view.submit();
    expect(recoverPasswordWithCode).toHaveBeenCalledOnce();
  });

  it('keeps the session and the fields after a refusal, and allows another try', async () => {
    recoverPasswordWithCode.mockRejectedValueOnce(new ApiProblem(403, '', 'x'));
    const view = render();
    await view.submit();

    expect(view.alert()).toContain('Não foi possível usar o código');
    expect(logout).not.toHaveBeenCalled();
    expect(view.values()).toEqual([CODE, PASSWORD, PASSWORD]);
    expect(view.button.disabled).toBe(false);

    await view.submit();
    expect(view.alert()).toBeUndefined();
    expect(logout).toHaveBeenCalledOnce();
  });

  it('sends the code only once while the answer has not arrived', async () => {
    let answer!: () => void;
    recoverPasswordWithCode.mockReturnValue(new Promise<void>((resolve) => (answer = resolve)));
    const view = render();
    await view.submit();
    expect(view.button.disabled).toBe(true);
    await view.submit();
    expect(recoverPasswordWithCode).toHaveBeenCalledOnce();
    expect(logout).not.toHaveBeenCalled();

    answer();
    await vi.waitFor(() => expect(logout).toHaveBeenCalledOnce());
    await view.settle();
    expect(view.button.disabled).toBe(false);
  });
});
