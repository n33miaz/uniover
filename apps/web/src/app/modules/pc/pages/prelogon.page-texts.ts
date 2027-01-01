import { isStepUpRequired, problemOf } from '../../../core/auth/api-problem';
import { describeWait } from '../../../core/auth/countdown';
import type { PrelogonResult } from './prelogon.page-api';

/** The server does not always send `Retry-After`: its window is of one minute. */
const DEFAULT_WAIT_SECONDS = 60;

export function prelogonFailedText(): string {
  return $localize`:@@pc.prelogon.failed:Não foi possível abrir a tela de entrada. Tente de novo.`;
}

/** Why the PC refused a connection that the server had already passed on. */
export function prelogonRefusalText(reason: PrelogonResult['reason']): string {
  switch (reason) {
    case 'busy':
      return $localize`:@@pc.prelogon.busy:Já há uma conexão em andamento neste PC.`;
    case 'not_ready':
      return $localize`:@@pc.prelogon.not-ready:O PC saiu da tela de entrada.`;
    case 'proof':
      return $localize`:@@pc.prelogon.proof:O PC não aceitou a confirmação. Tente de novo.`;
    default:
      return prelogonFailedText();
  }
}

export function prelogonErrorText(error: unknown): string {
  const problem = problemOf(error);
  if (problem?.isNetwork) {
    return $localize`:@@pc.prelogon.network:Sem resposta. Confira a conexão e tente de novo.`;
  }
  if (problem && (isStepUpRequired(problem) || problem.status === 403)) {
    return $localize`:@@pc.prelogon.step-up:A confirmação não valeu. Confirme de novo.`;
  }
  if (problem?.status === 404) {
    return $localize`:@@pc.prelogon.unknown:Este PC não aceita esta conexão agora.`;
  }
  switch (problem?.kind) {
    case 'prelogon-busy':
      return prelogonRefusalText('busy');
    case 'prelogon-not-ready':
      return prelogonRefusalText('not_ready');
    case 'prelogon-session-gone':
      return $localize`:@@pc.prelogon.session-gone:A conexão terminou antes da confirmação. Abra de novo.`;
  }
  if (problem?.status === 503) {
    return $localize`:@@pc.prelogon.offline:O PC está sem sinal. Espere ele voltar e tente de novo.`;
  }
  if (problem?.status === 429) {
    const wait = describeWait(problem.retryAfterSeconds ?? DEFAULT_WAIT_SECONDS);
    return $localize`:@@pc.prelogon.wait:Muitas tentativas. Espere ${wait}:wait: para tentar de novo.`;
  }
  return prelogonFailedText();
}
