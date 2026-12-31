import { TestBed } from '@angular/core/testing';
import { ApiProblem } from '../../core/auth/api-problem';
import { AuthApi } from '../../core/auth/auth-api';
import { AuthService } from '../../core/auth/auth.service';
import { SessionState } from '../../core/session/session-state';
import { FamilyConfirm } from './family-confirm';

const WRONG_PASSWORD = 'Senha incorreta. Confira e tente de novo.';

function stepUp(action: string | null = 'identity.invite'): ApiProblem {
  return new ApiProblem(403, 'step-up-required', 'Confirm', null, action);
}

const wrongPassword = () => new ApiProblem(403, 'invalid-password', 'Wrong');

async function setup(guest = true) {
  const ask = vi.fn<(token: string, action: string, password: string) => Promise<unknown>>();
  ask.mockResolvedValue({});
  const authorized = vi.fn((call: (token: string) => Promise<unknown>) => call('token'));
  TestBed.configureTestingModule({
    providers: [
      { provide: AuthApi, useValue: { stepUpWithPassword: ask } },
      { provide: AuthService, useValue: { authorized } },
      { provide: SessionState, useValue: { isGuest: () => guest } },
    ],
  });
  const fixture = TestBed.createComponent(FamilyConfirm);
  const el = fixture.nativeElement as HTMLElement;
  const settle = async () => {
    await new Promise((resolve) => setTimeout(resolve));
    fixture.detectChanges();
  };
  await settle();

  const dialog = el.querySelector('dialog') as HTMLDialogElement;
  const input = () => el.querySelector('input');
  const submit = () => el.querySelector('button[type="submit"]') as HTMLButtonElement;
  const type = async (password: string) => {
    const field = input() as HTMLInputElement;
    field.value = password;
    field.dispatchEvent(new Event('input'));
    await settle();
  };
  const send = async () => {
    el.querySelector('form')?.dispatchEvent(new Event('submit', { cancelable: true }));
    await settle();
  };
  const back = async () => {
    el.querySelector<HTMLButtonElement>('button[type="button"]')?.click();
    await settle();
  };
  const alert = () => el.querySelector('[role="alert"]')?.textContent?.trim() ?? null;

  return {
    component: fixture.componentInstance,
    ask,
    authorized,
    dialog,
    input,
    submit,
    type,
    send,
    back,
    alert,
    settle,
  };
}

/** Starts a run that the server holds until it is confirmed, and waits for the dialog. */
async function asked(screen: Awaited<ReturnType<typeof setup>>) {
  const refusal = stepUp();
  const work = vi.fn<() => Promise<string>>().mockRejectedValueOnce(refusal);
  work.mockResolvedValue('done');
  const result = screen.component.run(work);
  const outcome = result.catch((error: unknown) => error);
  await screen.settle();
  return { refusal, work, result, outcome };
}

describe('FamilyConfirm', () => {
  it('returns the result without asking when the server does not require it', async () => {
    const screen = await setup();
    await expect(screen.component.run(() => Promise.resolve(7))).resolves.toBe(7);
    expect(screen.dialog.open).toBe(false);
    expect(screen.ask).not.toHaveBeenCalled();
  });

  it.each([
    ['another kind of error', new Error('boom'), true],
    ['another refusal', new ApiProblem(403, 'forbidden', 'No'), true],
    ['a step-up without an action', stepUp(null), true],
    ['an account that is not a guest', stepUp(), false],
  ])('rethrows %s without opening', async (_case, error, guest) => {
    const screen = await setup(guest);
    const work = vi.fn(() => Promise.reject(error));
    await expect(screen.component.run(work)).rejects.toBe(error);
    expect(work).toHaveBeenCalledTimes(1);
    expect(screen.dialog.open).toBe(false);
  });

  it('opens with an empty, focused field and nothing to submit', async () => {
    const screen = await setup();
    await asked(screen);
    await screen.settle();

    expect(screen.dialog.open).toBe(true);
    expect(screen.input()?.value).toBe('');
    expect(document.activeElement).toBe(screen.input());
    expect(screen.submit().disabled).toBe(true);
    expect(screen.alert()).toBeNull();

    await screen.send();
    expect(screen.ask).not.toHaveBeenCalled();
    await screen.back();
  });

  it('confirms with the password, does the work again and closes', async () => {
    const screen = await setup();
    const { work, result } = await asked(screen);

    await screen.type('a-long-password');
    expect(screen.submit().disabled).toBe(false);
    await screen.send();

    await expect(result).resolves.toBe('done');
    expect(screen.ask).toHaveBeenCalledExactlyOnceWith(
      'token',
      'identity.invite',
      'a-long-password',
    );
    expect(screen.authorized).toHaveBeenCalledWith(expect.any(Function), { stepUp: false });
    expect(work).toHaveBeenCalledTimes(2);
    expect(screen.dialog.open).toBe(false);
    expect(screen.input()).toBeNull();
  });

  it('gives up with the refusal of the server', async () => {
    const screen = await setup();
    const { refusal, work, outcome } = await asked(screen);

    await screen.type('typed');
    await screen.back();

    await expect(outcome).resolves.toBe(refusal);
    expect(work).toHaveBeenCalledTimes(1);
    expect(screen.ask).not.toHaveBeenCalled();
    expect(screen.dialog.open).toBe(false);
    expect(screen.input()).toBeNull();
  });

  it('treats Escape as giving up', async () => {
    const screen = await setup();
    const { refusal, outcome } = await asked(screen);
    const cancel = new Event('cancel', { cancelable: true });

    screen.dialog.dispatchEvent(cancel);

    expect(cancel.defaultPrevented).toBe(true);
    await expect(outcome).resolves.toBe(refusal);
  });

  it('gives up on a tap on the backdrop', async () => {
    const screen = await setup();
    const { refusal, outcome } = await asked(screen);
    const outside = { button: 0, clientX: -10, clientY: -10 };

    screen.dialog.dispatchEvent(
      Object.assign(new MouseEvent('pointerdown', outside), { isPrimary: true }),
    );
    screen.dialog.dispatchEvent(new MouseEvent('click', outside));

    await expect(outcome).resolves.toBe(refusal);
    expect(screen.dialog.open).toBe(false);
  });

  it('shows a wrong password and lets the person try again', async () => {
    const screen = await setup();
    screen.ask.mockRejectedValueOnce(wrongPassword());
    const { result } = await asked(screen);

    await screen.type('wrong');
    await screen.send();
    expect(screen.alert()).toBe(WRONG_PASSWORD);
    expect(screen.dialog.open).toBe(true);
    expect(screen.submit().disabled).toBe(false);

    await screen.type('right');
    await screen.send();
    await expect(result).resolves.toBe('done');
    expect(screen.alert()).toBeNull();
  });

  it('stays busy and sends once while the server has not answered', async () => {
    const screen = await setup();
    let answer: (value: unknown) => void = () => undefined;
    screen.ask.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const { result } = await asked(screen);

    await screen.type('a-long-password');
    await screen.send();
    expect(screen.submit().disabled).toBe(true);
    await screen.send();
    expect(screen.ask).toHaveBeenCalledTimes(1);

    answer({});
    await expect(result).resolves.toBe('done');
  });

  it('ignores a late confirmation after the person gave up', async () => {
    const screen = await setup();
    let answer: (value: unknown) => void = () => undefined;
    screen.ask.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const { refusal, work, outcome } = await asked(screen);

    await screen.type('a-long-password');
    await screen.send();
    await screen.back();
    answer({});
    await screen.settle();

    await expect(outcome).resolves.toBe(refusal);
    expect(work).toHaveBeenCalledTimes(1);
  });

  it('uses the same password for a second confirmation without asking again', async () => {
    const screen = await setup();
    const work = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(stepUp('first'))
      .mockRejectedValueOnce(stepUp('second'))
      .mockResolvedValue('done');
    const result = screen.component.run(work);
    await screen.settle();

    await screen.type('a-long-password');
    await screen.send();

    await expect(result).resolves.toBe('done');
    expect(screen.ask.mock.calls.map(([, action]) => action)).toEqual(['first', 'second']);
    expect(work).toHaveBeenCalledTimes(3);
  });

  it('asks again when the second confirmation refuses the kept password', async () => {
    const screen = await setup();
    screen.ask.mockResolvedValueOnce({}).mockRejectedValueOnce(wrongPassword());
    const second = stepUp('second');
    const work = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(stepUp('first'))
      .mockRejectedValueOnce(second);
    const outcome = screen.component.run(work).catch((error: unknown) => error);
    await screen.settle();

    await screen.type('a-long-password');
    await screen.send();
    expect(screen.dialog.open).toBe(true);
    expect(screen.alert()).toBe(WRONG_PASSWORD);

    await screen.back();
    await expect(outcome).resolves.toBe(second);
  });

  it('does not confirm the same action twice', async () => {
    const screen = await setup();
    const again = stepUp();
    const work = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(stepUp())
      .mockRejectedValueOnce(again);
    const outcome = screen.component.run(work).catch((error: unknown) => error);
    await screen.settle();

    await screen.type('a-long-password');
    await screen.send();

    await expect(outcome).resolves.toBe(again);
    expect(screen.ask).toHaveBeenCalledTimes(1);
    expect(screen.dialog.open).toBe(false);
  });

  it('opens clean for the next run', async () => {
    const screen = await setup();
    screen.ask.mockRejectedValueOnce(wrongPassword());
    await asked(screen);
    await screen.type('wrong');
    await screen.send();
    await screen.back();

    await asked(screen);

    expect(screen.dialog.open).toBe(true);
    expect(screen.dialog.classList).not.toContain('closing');
    expect(screen.input()?.value).toBe('');
    expect(screen.alert()).toBeNull();
    await screen.back();
  });
});
