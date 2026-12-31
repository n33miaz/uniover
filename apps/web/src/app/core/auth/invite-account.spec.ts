import { TestBed } from '@angular/core/testing';
import { ApiProblem, networkProblem } from './api-problem';
import { MAX_DISPLAY_NAME } from './display-name';
import { INVITE_SECRET, InviteAccount } from './invite-account';

const problem = (
  status: number,
  retryAfter: number | null = null,
  fieldErrors: Record<string, string[]> = {},
) => new ApiProblem(status, 'kind', 'title', null, null, retryAfter, fieldErrors);

describe('INVITE_SECRET', () => {
  it.each(['a'.repeat(20), 'a'.repeat(43), 'a'.repeat(64), 'AZaz09_-'.repeat(4)])(
    'accepts the base64url text %s',
    (secret) => expect(INVITE_SECRET.test(secret)).toBe(true),
  );

  it.each([
    '',
    'a'.repeat(19),
    'a'.repeat(65),
    `${'a'.repeat(20)}+`,
    `${'a'.repeat(20)}/`,
    `${'a'.repeat(20)}=`,
    ` ${'a'.repeat(20)}`,
    `${'a'.repeat(20)}\n`,
  ])('rejects %j', (secret) => expect(INVITE_SECRET.test(secret)).toBe(false));
});

describe('InviteAccount', () => {
  let account: InviteAccount;

  beforeEach(() => {
    vi.useFakeTimers();
    TestBed.configureTestingModule({ providers: [InviteAccount] });
    account = TestBed.inject(InviteAccount);
  });

  afterEach(() => vi.useRealTimers());

  it('starts without messages, banner or wait', () => {
    expect(account.nameError()).toBeNull();
    expect(account.emailError()).toBeNull();
    expect(account.banner()).toBeNull();
    expect(account.blocked()).toBe(false);
    expect(account.countdown().total).toBe(0);
  });

  describe('name', () => {
    const empty = 'Escreva como devemos te chamar.';

    it.each(['nameTouched', 'submitted'] as const)('asks for an empty name after %s', (flag) => {
      account.name.set('   ');
      account[flag].set(true);
      expect(account.nameError()).toBe(empty);
    });

    it('reports a name over the limit before the field is left', () => {
      account.name.set('a'.repeat(MAX_DISPLAY_NAME));
      expect(account.nameError()).toBeNull();
      account.name.set('a'.repeat(MAX_DISPLAY_NAME + 1));
      expect(account.nameError()).toBe(`O nome pode ter até ${MAX_DISPLAY_NAME} caracteres.`);
    });

    it('keeps the refusal of the server over a valid name until it is cleared', () => {
      account.name.set('Ana');
      account.nameRefused.set(true);
      expect(account.nameError()).toBe('Esse nome não pode ser usado. Confira e tente de novo.');
      account.nameRefused.set(false);
      expect(account.nameError()).toBeNull();
    });
  });

  describe('e-mail', () => {
    it.each(['emailTouched', 'submitted'] as const)('asks for a blank e-mail after %s', (flag) => {
      account.email.set('   ');
      account[flag].set(true);
      expect(account.emailError()).toBe('Informe o seu e-mail.');
    });

    it('checks the shape of the trimmed e-mail only after the field is left', () => {
      account.email.set('name');
      expect(account.emailError()).toBeNull();
      account.emailTouched.set(true);
      expect(account.emailError()).toBe('Confira o e-mail: algo como nome@exemplo.com.');
      account.email.set('  name@example.com  ');
      expect(account.emailError()).toBeNull();
    });

    it('shows a taken e-mail in the field and in the banner until it is cleared', () => {
      account.refuse(problem(409));
      expect(account.emailError()).toBe('Escolha outro e-mail.');
      expect(account.banner()?.heading).toBe('Este e-mail não pode ser usado.');
      account.emailTaken.set(false);
      expect(account.emailError()).toBeNull();
      expect(account.banner()).toBeNull();
    });
  });

  describe('refuse', () => {
    it('puts a refused name in its field, without a banner', () => {
      account.refuse(problem(400, null, { name: ['invalid'] }));
      expect(account.nameRefused()).toBe(true);
      expect(account.error()).toBeNull();
      expect(account.banner()).toBeNull();
    });

    it('treats a 400 about other fields as a bad request', () => {
      account.refuse(problem(400, null, { email: ['invalid'] }));
      expect(account.nameRefused()).toBe(false);
      expect(account.error()).toBe('bad-request');
    });

    it.each([
      ['no answer', networkProblem(), 'network'],
      ['a server failure', problem(500), 'failed'],
      ['an error that is not from HTTP', null, 'failed'],
    ] as const)('maps %s', (_, refused, error) => {
      account.refuse(refused);
      expect(account.error()).toBe(error);
      expect(account.blocked()).toBe(false);
    });
  });

  describe('rate limit', () => {
    it('counts the wait down and then says it is ready', () => {
      account.refuse(problem(429, 61));
      expect(account.blocked()).toBe(true);
      expect(account.countdown()).toEqual({ label: '1:01', words: '2 minutos', total: 61 });
      expect(account.banner()?.waiting).toBe(true);

      vi.advanceTimersByTime(60_000);
      expect(account.blocked()).toBe(true);
      expect(account.countdown()).toEqual({ label: '0:01', words: '2 minutos', total: 61 });

      vi.advanceTimersByTime(1_000);
      expect(account.blocked()).toBe(false);
      expect(account.banner()?.heading).toBe('Pronto, você já pode tentar de novo.');
    });

    it('rounds a fraction of a second up', () => {
      account.refuse(problem(429, 1.2));
      expect(account.countdown().total).toBe(2);
      expect(account.blocked()).toBe(true);
    });

    it.each([null, 0, -5])('only warns when the server asks for %s seconds', (retryAfter) => {
      account.refuse(problem(429, retryAfter));
      expect(account.countdown().total).toBe(0);
      expect(account.blocked()).toBe(false);
      expect(account.banner()).toMatchObject({ tone: 'warn', icon: 'clock', waiting: false });
    });
  });

  describe('renew', () => {
    it('clears the error of the previous link', () => {
      account.refuse(problem(500));
      account.renew();
      expect(account.error()).toBeNull();
      expect(account.banner()).toBeNull();
    });

    it('keeps the notice while the wait runs and clears it afterwards', () => {
      account.refuse(problem(429, 5));
      account.renew();
      expect(account.error()).toBe('rate-limited');
      expect(account.blocked()).toBe(true);

      vi.advanceTimersByTime(5_000);
      account.renew();
      expect(account.error()).toBeNull();
    });

    it('keeps what was typed', () => {
      account.name.set('Ana');
      account.email.set('ana@example.com');
      account.renew();
      expect(account.name()).toBe('Ana');
      expect(account.email()).toBe('ana@example.com');
    });
  });
});
