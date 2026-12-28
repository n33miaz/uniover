import type { ApiProblem } from '../../core/auth/api-problem';
import type { AuthBanner } from '../../core/auth/auth-notice';

/**
 * The way out that the page offers: the same link again, the sign-in that comes back to it, the families of the person or the
 * Início. `account` is the invite that creates an account: it takes the whole card and leads to the sign-in.
 */
export type WayOut = 'retry' | 'sign-in' | 'families' | 'home' | 'account';

export interface EnterRefusal {
  readonly banner: AuthBanner;
  readonly way: WayOut;
  /** What to do, when the heading and the detail do not say it. */
  readonly advice?: string;
}

function refusal(way: WayOut, heading: string, detail: string): EnterRefusal {
  return {
    way,
    banner: { tone: 'warn', role: 'alert', icon: 'alert-circle', heading, detail, waiting: false },
  };
}

/** The page was reloaded on the way: the link was not used. */
export const LOST = refusal(
  'home',
  $localize`:@@family.enter.lost:O convite se perdeu.`,
  $localize`:@@family.enter.lost-detail:Abra o link de novo.`,
);

export const OVER = refusal(
  'home',
  $localize`:@@family.enter.over:Este link não vale mais.`,
  $localize`:@@family.enter.over-detail:Peça outro a quem convidou.`,
);

export const FAILED = refusal(
  'retry',
  $localize`:@@family.enter.failed:Não deu certo.`,
  $localize`:@@family.enter.failed-detail:Tente de novo.`,
);

const accountRefusal = (
  more: Partial<AuthBanner>,
  heading: string,
  detail: string | null,
  advice: string,
): EnterRefusal => ({
  way: 'account',
  banner: { ...LOST.banner, icon: 'link-off', heading, detail, ...more },
  advice,
});

/** The invite that creates an account: an address without it, one that was cut and one that is over. */
export const NO_INVITE = accountRefusal(
  {},
  $localize`:@@auth.invite.missing.title:Convite não encontrado`,
  $localize`:@@auth.invite.missing.detail:Abra o link do convite que você recebeu.`,
  $localize`:@@auth.invite.missing.advice:Se não o encontrar, peça um novo a quem convidou você.`,
);

export const CUT_INVITE = accountRefusal(
  {},
  $localize`:@@auth.invite.incomplete.title:Convite incompleto`,
  $localize`:@@auth.invite.incomplete.detail:O link parece cortado. Abra o link que você recebeu, do começo ao fim.`,
  $localize`:@@auth.invite.incomplete.advice:Se continuar assim, peça um novo a quem convidou você.`,
);

export const OVER_INVITE = accountRefusal(
  { tone: 'bad', icon: 'mail-off' },
  $localize`:@@auth.invite.gone.title:Este convite não vale mais`,
  null,
  $localize`:@@auth.invite.gone.advice:Peça um novo link a quem convidou você.`,
);

/** The account does not use the module of the thing. */
export const CLOSED = {
  tv: refusal(
    'home',
    $localize`:@@family.enter.no-tv:Sua conta ainda não usa a TV.`,
    $localize`:@@family.enter.ask-admin:Peça ao administrador para liberar e abra o link de novo.`,
  ),
  pc: refusal(
    'home',
    $localize`:@@family.enter.no-pc:Sua conta ainda não usa o PC.`,
    $localize`:@@family.enter.ask-admin:Peça ao administrador para liberar e abra o link de novo.`,
  ),
  shopping: refusal(
    'home',
    $localize`:@@family.enter.no-shopping:Sua conta ainda não usa as Compras.`,
    $localize`:@@family.enter.ask-host:Peça a quem convidou para liberar.`,
  ),
};

/** What an old route refused about its link. */
export function thingRefusalOf(problem: ApiProblem | null, closed: EnterRefusal): EnterRefusal {
  if (problem?.status === 410 || problem?.status === 404) return OVER;
  switch (problem?.kind) {
    case 'usage-time':
      // Only the time of use is over (ADR 0051): the link is not spent.
      return refusal(
        'retry',
        $localize`:@@family.enter.pc-time:Seu tempo de PC acabou por agora.`,
        $localize`:@@family.enter.pc-time-detail:Tente de novo mais tarde.`,
      );
    case 'shopping-member-in-another-group':
      return refusal(
        'home',
        $localize`:@@family.enter.other-list:Você já tem uma lista com itens ou compras registradas.`,
        $localize`:@@family.enter.other-list-detail:Tire todos os itens da lista ou saia do grupo em que está e abra o link de novo.`,
      );
    case 'shopping-group-changed':
      return refusal(
        'retry',
        $localize`:@@family.enter.list-changed:A situação mudou.`,
        $localize`:@@family.enter.failed-detail:Tente de novo.`,
      );
  }
  return problem?.status === 403 ? closed : FAILED;
}

/** What the API refused about the link or the family; `null` for the rest, which the notices of the invites already say. */
export function refusalOf(problem: ApiProblem | null, signedIn: boolean): EnterRefusal | null {
  if (problem?.status === 410) return OVER;
  switch (problem?.kind) {
    case 'household-full':
      return refusal(
        'retry',
        $localize`:@@family.full:A família já está completa.`,
        $localize`:@@family.enter.full-detail:Avise quem convidou.`,
      );
    case 'household-already-in':
      // The same answer for who holds the family and for who is in it.
      return refusal(
        'home',
        $localize`:@@family.enter.already-in:Você já está nesta família.`,
        $localize`:@@family.enter.already-in-detail:O link é para outra pessoa.`,
      );
    case 'household-too-many':
      return refusal(
        'families',
        $localize`:@@family.enter.too-many:Você está em famílias demais.`,
        $localize`:@@family.enter.too-many-detail:Saia de uma e abra o link.`,
      );
    case 'household-too-many-shares':
      return refusal(
        'retry',
        $localize`:@@family.enter.too-many-shares:Há coisas demais na família.`,
        $localize`:@@family.enter.too-many-shares-detail:Avise quem convidou.`,
      );
    case 'household-not-allowed':
    case 'household-new-accounts-limit':
      return signedIn
        ? refusal(
            'home',
            $localize`:@@family.enter.not-allowed:Esta conta não pode entrar.`,
            $localize`:@@family.enter.not-allowed-detail:Fale com quem convidou.`,
          )
        : refusal(
            'sign-in',
            $localize`:@@family.enter.no-new-accounts:Este link não cria contas.`,
            $localize`:@@family.enter.no-new-accounts-detail:Entre com a sua conta.`,
          );
  }
  return null;
}
