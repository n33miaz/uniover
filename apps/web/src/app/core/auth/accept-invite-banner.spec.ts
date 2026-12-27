import { InviteBannerState, inviteBanner } from './accept-invite-banner';
import { MIN_PASSWORD_LENGTH } from './password-strength';

describe('inviteBanner', () => {
  const banner = (state: Partial<InviteBannerState> = {}) =>
    inviteBanner({ emailTaken: false, error: null, waitTotal: 0, blocked: false, ...state });

  it('shows nothing without an error', () => {
    expect(banner()).toBeNull();
    expect(banner({ waitTotal: 30, blocked: true })).toBeNull();
  });

  it('explains a refused e-mail before any other error', () => {
    expect(banner({ emailTaken: true, error: 'network' })).toEqual({
      tone: 'warn',
      role: 'alert',
      icon: 'alert-circle',
      heading: 'Este e-mail não pode ser usado.',
      detail: 'O seu convite continua valendo: escolha outro e-mail e tente de novo.',
      waiting: false,
    });
  });

  it.each([
    [
      'too-short',
      'bad',
      'alert-circle',
      `A senha precisa ter ao menos ${MIN_PASSWORD_LENGTH} caracteres.`,
      null,
    ],
    ['bad-request', 'bad', 'alert-circle', 'Confira o e-mail e a senha digitados.', null],
    [
      'network',
      'warn',
      'wifi-off',
      'Sem conexão com o servidor.',
      'Verifique a sua internet e tente de novo.',
    ],
    [
      'failed',
      'warn',
      'alert-circle',
      'Não foi possível criar a conta agora.',
      'Algo deu errado do nosso lado. Tente de novo em instantes.',
    ],
  ] as const)('describes the %s error', (error, tone, icon, heading, detail) => {
    expect(banner({ error })).toEqual({
      tone,
      role: 'alert',
      icon,
      heading,
      detail,
      waiting: false,
    });
  });

  it.each([
    ['with the countdown while the wait runs', 30, true],
    ['without a countdown when the server gave no time', 0, false],
  ])('warns about too many attempts %s', (_, waitTotal, blocked) => {
    expect(banner({ error: 'rate-limited', waitTotal, blocked })).toEqual({
      tone: 'warn',
      role: 'alert',
      icon: 'clock',
      heading: 'Muitas tentativas seguidas.',
      detail: 'Espere um pouco antes de tentar de novo.',
      waiting: blocked,
    });
  });

  it('says it is ready when the wait is over', () => {
    expect(banner({ error: 'rate-limited', waitTotal: 30 })).toEqual({
      tone: 'ok',
      role: 'status',
      icon: 'check-circle',
      heading: 'Pronto, você já pode tentar de novo.',
      detail: null,
      waiting: false,
    });
  });
});
