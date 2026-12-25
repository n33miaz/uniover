import {
  DirectOfferRefusal,
  DirectOpenCause,
  offerRefusalOf,
} from '../../../core/direct/direct-channel';
import { PcFailureKind, pcFailureOf } from './pc-failure';

/**
 * Por que a tela do PC não abriu ou caiu. Lista fechada: é o que vai para a telemetria, então nunca leva mensagem de erro,
 * oferta, resposta nem token.
 */
export type ScreenFailureCause =
  | DirectOfferRefusal
  | DirectOpenCause
  | `offer-${PcFailureKind}`
  | 'setup'
  | 'local-offer'
  | 'scope-missing'
  | 'remote-answer'
  | 'auth-send'
  | 'request-send'
  | 'start-timeout'
  | 'frame-timeout'
  | 'channel-closed'
  | 'channel-error'
  | 'connection-failed'
  | 'invalid-message'
  | 'frame-paint'
  | 'direct-lost'
  | 'access-lost';

/** The server or the owner of the PC said no: the person has to act, and asking again by itself changes nothing. */
const REFUSED: ReadonlySet<ScreenFailureCause> = new Set<ScreenFailureCause>([
  'forbidden',
  'offer-forbidden',
  'device-denied',
]);
/** Waits for something to change elsewhere (a yes on the PC, the permission back): asked again only from time to time. */
const WAITING: ReadonlySet<ScreenFailureCause> = new Set<ScreenFailureCause>([
  'device-pending',
  'device-unknown',
  'access-lost',
]);

export function refusedScreenFailure(cause: ScreenFailureCause): boolean {
  return REFUSED.has(cause);
}

/** Whether the page replaces the session at once, and then with the growing waits (warm). */
export function retryableScreenFailure(cause: ScreenFailureCause): boolean {
  return !REFUSED.has(cause) && !WAITING.has(cause);
}

export function screenFailureCode(cause: ScreenFailureCause): string {
  return `screen.${cause}`;
}

/** A causa de uma oferta que não voltou com resposta: a recusa conhecida da API ou o tipo da falha do pedido. */
export function offerFailureCause(error: unknown): ScreenFailureCause {
  return offerRefusalOf(error) ?? `offer-${pcFailureOf(error).kind}`;
}

/** O complemento do aviso de que o canal direto não abriu; as recusas da API têm texto próprio. */
export function directOpenDetail(cause: Exclude<DirectOpenCause, DirectOfferRefusal>): string {
  switch (cause) {
    case 'start-timeout':
      return $localize`:@@pc.screen.cause.direct-start:O PC não confirmou o canal direto a tempo.`;
    case 'offer-network':
      return $localize`:@@pc.screen.cause.network:Sem conexão com o servidor.`;
    case 'offer-session':
      return $localize`:@@pc.screen.cause.direct-session:O servidor não reconheceu a sessão deste aparelho.`;
    case 'offer-unavailable':
      return $localize`:@@pc.screen.cause.direct-unavailable:O servidor está indisponível no momento.`;
    case 'offer-failed':
      return $localize`:@@pc.screen.cause.direct-offer:O pedido para abrir o canal direto não foi concluído.`;
    case 'access-lost':
      return $localize`:@@pc.screen.cause.direct-access:O acesso ao canal direto deste PC deixou de valer.`;
    case 'setup':
    case 'local-offer':
      return $localize`:@@pc.screen.cause.browser:O navegador não conseguiu preparar a conexão.`;
    case 'remote-answer':
      return $localize`:@@pc.screen.cause.answer:O navegador não aceitou a resposta do PC.`;
    case 'auth-send':
      return $localize`:@@pc.screen.cause.send:O pedido não pôde ser enviado ao PC.`;
    case 'connection-failed':
      return $localize`:@@pc.screen.cause.connection:A conexão com o PC caiu.`;
    case 'open-timeout':
      return $localize`:@@pc.screen.cause.open-timeout:O canal direto com o PC não abriu a tempo.`;
    case 'clock-timeout':
      return $localize`:@@pc.screen.cause.clock-timeout:O PC não respondeu ao teste do canal direto.`;
    default:
      return $localize`:@@pc.screen.cause.offer:O pedido para abrir a tela não foi concluído.`;
  }
}
