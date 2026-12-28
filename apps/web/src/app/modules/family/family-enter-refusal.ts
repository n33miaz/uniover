import type { ApiProblem } from '../../core/auth/api-problem';
import type { AuthBanner } from '../../core/auth/auth-notice';

/** The way out that the page offers: the same link again, the sign-in, the families of the person or the Início. */
export type WayOut = 'retry' | 'sign-in' | 'families' | 'home';

export interface EnterRefusal {
  readonly banner: AuthBanner;
  readonly way: WayOut;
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
