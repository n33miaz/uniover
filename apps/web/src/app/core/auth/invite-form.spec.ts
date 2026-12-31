import { Component, signal, viewChild } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { DISPLAY_NAME_INPUT_LIMIT } from './display-name';
import { InviteAccount } from './invite-account';
import { InviteForm } from './invite-form';

const ANNOUNCE_DELAY_MS = 900;
const PASSWORD = 'abcdefgh12';

@Component({
  imports: [InviteForm],
  providers: [InviteAccount],
  template: `
    @if (shown()) {
      <app-invite-form [asks]="asks()" [create]="create" />
    }
  `,
})
class Host {
  readonly form = viewChild(InviteForm);
  readonly shown = signal(true);
  readonly asks = signal<'confirmation' | 'name'>('confirmation');
  readonly create = vi.fn<() => Promise<boolean>>().mockResolvedValue(true);
}

describe('InviteForm', () => {
  afterEach(() => vi.useRealTimers());

  function setup(asks: 'confirmation' | 'name' = 'confirmation') {
    const fixture = TestBed.createComponent(Host);
    const host = fixture.componentInstance;
    host.asks.set(asks);
    fixture.detectChanges();
    const account = fixture.debugElement.injector.get(InviteAccount);
    const el = fixture.nativeElement as HTMLElement;
    const find = <T extends HTMLElement = HTMLElement>(selector: string) =>
      el.querySelector<T>(selector);
    const input = (field: 'name' | 'email' | 'password' | 'confirmation') =>
      find<HTMLInputElement>(`#invite-${field}`)!;
    const render = () => TestBed.tick();
    const type = (field: 'password' | 'confirmation', value: string) => {
      input(field).value = value;
      input(field).dispatchEvent(new Event('input'));
      render();
    };
    const submit = async () => {
      find('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
      render();
      await Promise.resolve();
      render();
    };
    const fill = (
      values: Partial<Record<'name' | 'email' | 'password' | 'confirmation', string>>,
    ) => {
      account.name.set(values.name ?? '');
      account.email.set(values.email ?? 'ana@exemplo.com');
      account.password.set(values.password ?? PASSWORD);
      account.confirmation.set(values.confirmation ?? PASSWORD);
      render();
    };
    const announcement = () => find('form > p[role="status"]')!.textContent!.trim();
    return { fixture, host, account, find, input, render, type, submit, fill, announcement };
  }

  describe('fields', () => {
    it('asks for the password twice and no name by default', () => {
      const { input, find } = setup();

      expect(input('email').type).toBe('email');
      expect(input('password').type).toBe('password');
      expect(input('confirmation').type).toBe('password');
      expect(input('password').getAttribute('enterkeyhint')).toBe('next');
      expect(find('#invite-name')).toBeNull();
    });

    it('asks for a name instead of the confirmation in name mode', () => {
      const { input, find } = setup('name');

      expect(input('name').getAttribute('maxlength')).toBe(String(DISPLAY_NAME_INPUT_LIMIT));
      expect(input('password').getAttribute('enterkeyhint')).toBe('go');
      expect(find('#invite-confirmation')).toBeNull();
    });
  });

  describe('password feedback', () => {
    it('follows the length rule and the strength as the password changes', () => {
      const { account, find, render } = setup();
      const rule = () => find('.rule')!.getAttribute('data-state');
      const level = () => find('.strength')?.getAttribute('data-level') ?? null;

      expect(rule()).toBe('pending');
      expect(level()).toBeNull();

      account.password.set('abc');
      render();
      expect(rule()).toBe('pending');
      expect(level()).toBe('1');
      expect(find('.strength-text')!.textContent).toContain('Fraca');

      account.password.set(PASSWORD);
      render();
      expect(rule()).toBe('met');
      expect(level()).toBe('3');
      expect(find('.strength-text')!.textContent).toContain('Boa');

      account.password.set('Abcdefgh12!@#$xyz9');
      render();
      expect(level()).toBe('4');
      expect(find('.strength-text')!.textContent).toContain('Forte');
    });

    it('marks the length rule as invalid once a send was tried', () => {
      const { account, find, input, render } = setup();

      account.password.set('abc');
      account.submitted.set(true);
      render();

      expect(find('.rule')!.getAttribute('data-state')).toBe('invalid');
      expect(input('password').getAttribute('aria-invalid')).toBe('true');
    });

    it('warns of a mismatch only after the field is left, and refuses it after a send', () => {
      const { account, find, input, render } = setup();
      const status = () => find('#invite-confirmation-status');
      const invalid = () => input('confirmation').getAttribute('aria-invalid');

      account.password.set(PASSWORD);
      account.confirmation.set('abc');
      render();
      expect(status()).toBeNull();
      expect(invalid()).toBeNull();

      input('confirmation').dispatchEvent(new Event('blur'));
      render();
      expect(status()!.getAttribute('data-tone')).toBe('warn');
      expect(status()!.textContent).toContain('As senhas ainda não são iguais.');
      expect(invalid()).toBe('true');

      account.submitted.set(true);
      render();
      expect(status()!.getAttribute('data-tone')).toBe('bad');
      expect(invalid()).toBe('true');

      account.confirmation.set(PASSWORD);
      render();
      expect(status()!.getAttribute('data-tone')).toBe('ok');
      expect(status()!.textContent).toContain('As senhas conferem.');
      expect(invalid()).toBeNull();
    });

    it('asks to repeat the password when the confirmation was left empty', () => {
      const { account, find, render } = setup();

      account.password.set(PASSWORD);
      account.confirmationTouched.set(true);
      render();

      expect(find('#invite-confirmation-status')!.textContent).toContain(
        'Repita a senha para conferir.',
      );
    });
  });

  describe('send', () => {
    it.each([
      ['a missing e-mail', { email: '' }, 'email'],
      ['an invalid e-mail', { email: 'ana' }, 'email'],
      ['a short password', { password: 'abc', confirmation: 'abc' }, 'password'],
      ['a missing confirmation', { confirmation: '' }, 'confirmation'],
      ['a different confirmation', { confirmation: `${PASSWORD}x` }, 'confirmation'],
    ] as const)('refuses %s and focuses the field', async (_case, values, field) => {
      const { host, account, input, fill, submit } = setup();
      fill(values);

      await submit();

      expect(host.create).not.toHaveBeenCalled();
      expect(account.submitted()).toBe(true);
      expect(document.activeElement).toBe(input(field));
    });

    it('speaks the mismatch when the confirmation already has the focus', async () => {
      const { host, input, fill, submit, announcement } = setup();
      fill({ confirmation: 'abc' });
      input('confirmation').focus();

      await submit();

      expect(host.create).not.toHaveBeenCalled();
      expect(announcement()).toBe('As senhas ainda não são iguais.');
    });

    it('refuses a missing name in name mode', async () => {
      const { host, input, fill, submit } = setup('name');
      fill({ name: '  ' });

      await submit();

      expect(host.create).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(input('name'));
    });

    it('sends valid data once and clears the passwords', async () => {
      const { host, account, fill, submit } = setup();
      fill({});

      await submit();

      expect(host.create).toHaveBeenCalledTimes(1);
      expect(account.password()).toBe('');
      expect(account.confirmation()).toBe('');
      expect(account.busy()).toBe(false);
    });

    it('sends in name mode without a confirmation', async () => {
      const { host, fill, submit } = setup('name');
      fill({ name: 'Ana', confirmation: '' });

      await submit();

      expect(host.create).toHaveBeenCalledTimes(1);
    });

    it('keeps the passwords when the page answered for itself', async () => {
      const { host, account, fill, submit } = setup();
      host.create.mockResolvedValue(false);
      fill({});

      await submit();

      expect(account.password()).toBe(PASSWORD);
      expect(account.confirmation()).toBe(PASSWORD);
    });
  });

  describe('password announcement', () => {
    function typing() {
      const context = setup();
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const wait = (ms: number) => {
        vi.advanceTimersByTime(ms);
        context.render();
      };
      return { ...context, wait };
    }

    it('speaks once, after the typing stops', () => {
      const { type, wait, announcement } = typing();

      type('password', 'abc');
      type('password', PASSWORD);
      wait(ANNOUNCE_DELAY_MS - 1);
      expect(announcement()).toBe('');

      wait(1);
      expect(announcement()).toBe(
        'Requisito cumprido: ao menos 10 caracteres. Força da senha: Boa.',
      );
    });

    it('speaks only what changed since the last time', () => {
      const { type, wait, announcement } = typing();
      type('password', PASSWORD);
      wait(ANNOUNCE_DELAY_MS);

      type('confirmation', PASSWORD);
      wait(ANNOUNCE_DELAY_MS);
      expect(announcement()).toBe('As senhas conferem.');

      type('password', 'abc');
      wait(ANNOUNCE_DELAY_MS);
      expect(announcement()).toBe(
        'Requisito pendente: ao menos 10 caracteres. As senhas não conferem.',
      );
    });

    it('stays silent when the form is destroyed before the delay ends', () => {
      const { host, type, wait, render } = typing();
      const form = host.form()!;
      type('password', PASSWORD);

      host.shown.set(false);
      render();
      wait(ANNOUNCE_DELAY_MS);

      expect(form['announcement']()).toBe('');
    });
  });
});
