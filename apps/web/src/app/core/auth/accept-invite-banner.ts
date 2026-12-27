import { AuthGlyphName } from './auth-glyph';
import { AuthBanner } from './auth-notice';
import { MIN_PASSWORD_LENGTH } from './password-strength';

export type InviteError = 'too-short' | 'bad-request' | 'rate-limited' | 'network' | 'failed';

/** What the banner of the invite form depends on; the page owns these values and clears them. */
export interface InviteBannerState {
  readonly emailTaken: boolean;
  readonly error: InviteError | null;
  /** The whole wait the server asked for, in seconds; 0 when it gave none. */
  readonly waitTotal: number;
  /** The wait is still running. */
  readonly blocked: boolean;
}

/** The banner at the top of the invite form, or `null` when there is nothing to say. */
export function inviteBanner(state: InviteBannerState): AuthBanner | null {
  // O e-mail recusado (409) explica o que fazer na faixa; o foco vai ao campo, que repete o essencial.
  if (state.emailTaken) {
    return plain(
      'alert-circle',
      $localize`:@@auth.invite.error.email-taken:Este e-mail não pode ser usado.`,
      $localize`:@@auth.invite.error.email-taken-detail:O seu convite continua valendo: escolha outro e-mail e tente de novo.`,
      'warn',
    );
  }
  switch (state.error) {
    case null:
      return null;
    case 'too-short':
      return plain(
        'alert-circle',
        $localize`:@@auth.invite.error.too-short:A senha precisa ter ao menos ${MIN_PASSWORD_LENGTH}:min: caracteres.`,
      );
    case 'bad-request':
      return plain(
        'alert-circle',
        $localize`:@@auth.invite.error.bad-request:Confira o e-mail e a senha digitados.`,
      );
    case 'rate-limited':
      return rateLimitBanner(state);
    case 'network':
      return plain(
        'wifi-off',
        $localize`:@@auth.invite.error.network:Sem conexão com o servidor.`,
        $localize`:@@auth.invite.error.network-detail:Verifique a sua internet e tente de novo.`,
        'warn',
      );
    default:
      return plain(
        'alert-circle',
        $localize`:@@auth.invite.error.failed:Não foi possível criar a conta agora.`,
        $localize`:@@auth.invite.error.failed-detail:Algo deu errado do nosso lado. Tente de novo em instantes.`,
        'warn',
      );
  }
}

function plain(
  icon: AuthGlyphName,
  heading: string,
  detail: string | null = null,
  tone: 'bad' | 'warn' = 'bad',
): AuthBanner {
  return { tone, role: 'alert', icon, heading, detail, waiting: false };
}

/** Limite de tentativas: conta a espera e, quando ela acaba, vira "pronto" sozinha (sem tempo do servidor, só avisa). */
function rateLimitBanner(state: InviteBannerState): AuthBanner {
  if (state.waitTotal > 0 && !state.blocked) {
    return {
      tone: 'ok',
      role: 'status',
      icon: 'check-circle',
      heading: $localize`:@@auth.invite.wait-over:Pronto, você já pode tentar de novo.`,
      detail: null,
      waiting: false,
    };
  }
  return {
    tone: 'warn',
    role: 'alert',
    icon: 'clock',
    heading: $localize`:@@auth.invite.error.rate-limited:Muitas tentativas seguidas.`,
    detail: $localize`:@@auth.invite.error.rate-limited-detail:Espere um pouco antes de tentar de novo.`,
    waiting: state.blocked,
  };
}
