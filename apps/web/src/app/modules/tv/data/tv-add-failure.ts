import { HttpErrorResponse } from '@angular/common/http';
import { isStepUpRequired, problemOf } from '../../../core/auth/api-problem';
import type { AddScanOutcome } from './tv-add-steps';

/** Why connecting a new TV stopped. */
export type AddFailure =
  | 'taken'
  | 'unreachable'
  | 'standby'
  | 'unsupported'
  | 'code'
  | 'wait'
  | 'stepup'
  | 'timeout'
  | 'offline'
  | 'gone'
  | 'switch'
  | 'permission'
  | 'refused'
  | 'blocked'
  | 'failed';

/** Why the TV did not accept this phone. Any other code, of older apps too: the question ended without an answer. */
const PHONE_ANSWERS: Readonly<Record<string, AddFailure>> = {
  refused: 'refused',
  refused_at_once: 'blocked',
  unreachable: 'unreachable',
  tv_off: 'standby',
  failed: 'failed',
};

export function phoneAnswerFailure(code: string | null): AddFailure | null {
  return code !== null && Object.hasOwn(PHONE_ANSWERS, code) ? PHONE_ANSWERS[code] : null;
}

/** The app found the TV on the network, and the TV says that it is off. */
export function isTvOff(error: unknown): boolean {
  return error instanceof HttpErrorResponse && error.error?.agentError === 'tv_off';
}

/** Why the API refused to create the TV: the passkey was not confirmed, the PC already has a TV, or anything else. */
export function createFailureOf(error: unknown): AddFailure {
  const problem = problemOf(error);
  if (problem && isStepUpRequired(problem)) return 'stepup';
  return error instanceof HttpErrorResponse && error.status === 409 ? 'taken' : 'failed';
}

/** The PC controls a TV already, so it takes no other: in the choice of the way and as a failure. */
export function addTakenText(): string {
  return $localize`:@@tv.add.fail.taken:Este PC já controla uma TV.`;
}

/** A short title and one sentence with what to do. */
export interface AddTrouble {
  readonly title: string;
  readonly how: string;
}

/** What the screen says about a search that did not end. By the phone itself there is no PC to blame. */
export function addScanText(status: AddScanOutcome, byPhone: boolean): AddTrouble {
  if (!byPhone) {
    if (status === 'offline' || status === 'timeout') return addFailureText('offline');
    if (status === 'unsupported') return addFailureText('unsupported');
    if (status === 'busy') {
      return {
        title: $localize`:@@tv.add.scan.busy.title:O PC já está procurando`,
        how: $localize`:@@tv.add.scan.busy.how:Espere um pouco e tente de novo.`,
      };
    }
  }
  return {
    title: $localize`:@@tv.add.scan.failed.title:A procura falhou`,
    how: byPhone
      ? $localize`:@@tv.add.scan.failed.phone:Veja se a TV está ligada e no mesmo Wi-Fi.`
      : $localize`:@@tv.add.fail.generic.how:Tente de novo.`,
  };
}

/** The list of who may connect a TV did not come. */
export function addNoListText(): AddTrouble {
  return {
    title: $localize`:@@tv.add.list.failed.title:Não deu para procurar`,
    how: $localize`:@@tv.add.list.failed.how:Veja a internet deste aparelho.`,
  };
}

/** What the screen says about each failure. `name`: the TV the person chose. */
export function addFailureText(failure: AddFailure, name?: string): AddTrouble {
  const failed = $localize`:@@tv.add.fail.title:Não deu para conectar`;
  const lookAtTv = name
    ? $localize`:@@tv.add.fail.look-named:Veja se “${name}:name:” está ligada e no mesmo Wi-Fi.`
    : $localize`:@@tv.add.fail.look-tv:Veja se ela está ligada e no mesmo Wi-Fi.`;
  switch (failure) {
    case 'taken':
      return { title: failed, how: addTakenText() };
    case 'unreachable':
      return {
        title: $localize`:@@tv.add.fail.unreachable.title:A TV não respondeu`,
        how: lookAtTv,
      };
    case 'standby':
      return {
        title: $localize`:@@tv.add.fail.standby.title:A TV está desligada`,
        how: name
          ? $localize`:@@tv.add.fail.standby.named:Ligue “${name}:name:” e tente de novo.`
          : $localize`:@@tv.add.fail.standby.how:Ligue a TV e tente de novo.`,
      };
    case 'unsupported':
      return {
        title: $localize`:@@tv.add.fail.unsupported.title:O PC precisa de atualização`,
        how: $localize`:@@tv.add.fail.unsupported.how:Atualize o UniOver nele e tente de novo.`,
      };
    case 'offline':
      return {
        title: $localize`:@@tv.add.fail.offline.title:O PC não respondeu`,
        how: $localize`:@@tv.add.fail.offline.how:Veja se ele está ligado e com internet.`,
      };
    case 'gone':
      return {
        title: $localize`:@@tv.add.fail.gone.title:A TV sumiu da rede`,
        how: $localize`:@@tv.add.fail.gone.how:Ligue a TV e procure de novo.`,
      };
    case 'switch':
      return {
        title: $localize`:@@tv.add.fail.switch.title:O PC não trocou de TV`,
        how: $localize`:@@tv.add.fail.switch.how:Veja se o PC e a TV estão ligados.`,
      };
    case 'permission':
      return {
        title: $localize`:@@tv.add.fail.permission.title:Sua conta não conecta TVs`,
        how: $localize`:@@tv.add.fail.permission.how:Peça a quem cuida da casa.`,
      };
    case 'refused':
      return {
        title: $localize`:@@tv.add.fail.refused.title:A TV recusou este celular`,
        how: $localize`:@@tv.add.fail.refused.how:Tente de novo e escolha Permitir na TV.`,
      };
    case 'blocked':
      return {
        title: $localize`:@@tv.add.fail.blocked.title:A TV recusou sem perguntar`,
        how: $localize`:@@tv.add.fail.blocked.how:Nas Configurações da TV, abra Gerenciador de Conexão de Dispositivos, Lista de Dispositivos, e libere UniOver Phone.`,
      };
    case 'code':
      return {
        title: $localize`:@@tv.add.fail.code.title:O código não serviu`,
        how: $localize`:@@tv.add.fail.code.how:Ele pode ter vencido. Peça outro.`,
      };
    case 'stepup':
      return {
        title: $localize`:@@tv.add.fail.stepup.title:Nada foi conectado`,
        how: $localize`:@@tv.add.fail.stepup.how:A passkey não foi confirmada.`,
      };
    case 'wait':
      return {
        title: $localize`:@@tv.add.fail.wait.title:Espere um pouco`,
        how: $localize`:@@tv.add.fail.wait.how:Tente de novo em alguns segundos.`,
      };
    case 'timeout':
      return {
        title: $localize`:@@tv.add.fail.timeout.title:A TV demorou para responder`,
        how: lookAtTv,
      };
    default:
      return { title: failed, how: $localize`:@@tv.add.fail.generic.how:Tente de novo.` };
  }
}
