import { HttpErrorResponse } from '@angular/common/http';
import { problemOf } from '../auth/api-problem';

/** O comando nem saiu (o canal não está aberto agora): quem chama segue pela nuvem, sem risco de repetir. */
export class DirectNotSent extends Error {}

/** O 409 `pc-direct-revoked`: a pessoa perdeu o acesso enquanto o canal abria. */
export function isDirectRevoked(error: unknown): boolean {
  if (!(error instanceof HttpErrorResponse) || error.status !== 409) return false;
  const type = (error.error as { type?: unknown } | null)?.type;
  return typeof type === 'string' && type.endsWith('/pc-direct-revoked');
}

/**
 * Por que a API recusou a última oferta do canal do PC, quando o `type` estável diz: sem a permissão (`forbidden`) ou
 * aparelho ainda não permitido pelo dono na tela do PC (`device-*`). Qualquer outra falha mantém `null`.
 */
export type DirectOfferRefusal =
  'forbidden' | 'device-pending' | 'device-denied' | 'device-unknown';

export function offerRefusalOf(error: unknown): DirectOfferRefusal | null {
  const problem = problemOf(error);
  if (problem?.status !== 403) return null;
  switch (problem.kind) {
    case 'pc-direct-forbidden':
      return 'forbidden';
    case 'pc-device-pending':
      return 'device-pending';
    case 'pc-device-denied':
      return 'device-denied';
    case 'pc-device-unknown':
      return 'device-unknown';
    default:
      return null;
  }
}

/** Em que passo da abertura do canal a falha aconteceu. */
export type DirectOpenStage =
  | 'setup'
  | 'local-offer'
  | 'offer'
  | 'remote-answer'
  | 'channels'
  | 'auth-send'
  | 'ready'
  | 'clock';

/**
 * Por que o canal direto não abriu. Lista fechada (vai para a telemetria: nunca leva mensagem de erro, oferta, resposta nem
 * token). Os nomes que já existem na tela do PC (`ScreenFailureCause`) são os mesmos.
 */
export type DirectOpenCause =
  | DirectOfferRefusal
  | 'offer-network'
  | 'offer-session'
  | 'offer-unavailable'
  | 'offer-failed'
  | 'access-lost'
  | 'setup'
  | 'local-offer'
  | 'remote-answer'
  | 'auth-send'
  | 'connection-failed'
  | 'open-timeout'
  | 'start-timeout'
  | 'clock-timeout';

/** A causa de uma falha de abertura, pelo erro e pelo passo em que ele aconteceu. */
export function directOpenCauseOf(error: unknown, stage: DirectOpenStage): DirectOpenCause {
  switch (stage) {
    case 'setup':
    case 'local-offer':
    case 'remote-answer':
    case 'auth-send':
      return stage;
    case 'channels':
      return 'open-timeout';
    case 'ready':
      return 'start-timeout';
    case 'clock':
      return 'clock-timeout';
    case 'offer': {
      if (isDirectRevoked(error)) return 'access-lost';
      const refusal = offerRefusalOf(error);
      if (refusal) return refusal;
      const problem = problemOf(error);
      if (problem === null) return 'offer-failed';
      if (problem.isNetwork) return 'offer-network';
      if (problem.status === 401) return 'offer-session';
      return problem.status >= 500 ? 'offer-unavailable' : 'offer-failed';
    }
  }
}

/** Um erro que a tela já sabe traduzir (`pcFailureOf`): o canal fala a língua das respostas da API. */
export function failureFor(code: string | undefined): HttpErrorResponse {
  switch (code) {
    case 'rate_limited':
      return new HttpErrorResponse({ status: 429 });
    case 'invalid_message':
    case 'not_allowed':
      return new HttpErrorResponse({ status: 400 });
    case 'expired':
    case 'not_ready':
      return new HttpErrorResponse({ status: 504 });
    default:
      return new HttpErrorResponse({ status: 502, error: { agentError: code ?? 'failed' } });
  }
}
