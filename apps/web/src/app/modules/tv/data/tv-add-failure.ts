import { HttpErrorResponse } from '@angular/common/http';
import { isStepUpRequired, problemOf } from '../../../core/auth/api-problem';

/** Why connecting a new TV stopped. */
export type AddFailure =
  | 'taken'
  | 'unreachable'
  | 'unsupported'
  | 'code'
  | 'wait'
  | 'stepup'
  | 'timeout'
  | 'offline'
  | 'gone'
  | 'switch'
  | 'permission'
  | 'failed';

/** Why the API refused to create the TV: the passkey was not confirmed, the PC already has a TV, or anything else. */
export function createFailureOf(error: unknown): AddFailure {
  const problem = problemOf(error);
  if (problem && isStepUpRequired(problem)) return 'stepup';
  return error instanceof HttpErrorResponse && error.status === 409 ? 'taken' : 'failed';
}

/** The account may not ask this TV to accept the control: shown before anything changes and as a failure. */
export function addPermissionText(): string {
  return $localize`:@@tv.add.fail.permission:Sua conta não pode controlar a TV, e esta TV precisa disso para aceitar o UniOver. Peça a quem administra o app para liberar o controle.`;
}

/** What the screen says about each failure. */
export function addFailureText(failure: AddFailure): string {
  switch (failure) {
    case 'taken':
      return $localize`:@@tv.add.fail.taken:Este PC já tem uma TV. Escolha outro PC.`;
    case 'unreachable':
      return $localize`:@@tv.add.fail.unreachable:A TV não respondeu ao PC. Confira se ela está ligada e na mesma rede.`;
    case 'unsupported':
      return $localize`:@@tv.add.fail.unsupported:O conector deste PC é antigo. Atualize-o e tente de novo.`;
    case 'offline':
      return $localize`:@@tv.add.fail.offline:O PC ficou sem conexão. Confira se ele está ligado e tente de novo.`;
    case 'gone':
      return $localize`:@@tv.add.fail.gone:A TV não apareceu mais na rede do PC. Ligue a TV e procure de novo.`;
    case 'switch':
      return $localize`:@@tv.add.fail.switch:O PC não confirmou a troca de TV. Confira se o PC e a TV estão ligados e tente de novo.`;
    case 'permission':
      return addPermissionText();
    case 'code':
      return $localize`:@@tv.add.fail.code:O código não serviu ou venceu. Peça outro.`;
    case 'stepup':
      return $localize`:@@tv.add.fail.stepup:A passkey não foi confirmada. Nada foi conectado.`;
    case 'wait':
      return $localize`:@@tv.add.fail.wait:Espere alguns segundos e tente de novo.`;
    case 'timeout':
      return $localize`:@@tv.add.fail.timeout:A TV não respondeu a tempo. Confira se a TV e o PC estão ligados e na mesma rede, e tente de novo.`;
    default:
      return $localize`:@@tv.add.fail.generic:Não deu para conectar agora. Tente de novo.`;
  }
}
