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

/**
 * Drops the page replaces by itself (warm): the network, the PC or the server went quiet for a moment. Refusals, a lost
 * permission and a missing scope need the person and are never retried.
 */
const RETRYABLE: ReadonlySet<ScreenFailureCause> = new Set<ScreenFailureCause>([
  'local-offer',
  'remote-answer',
  'auth-send',
  'request-send',
  'start-timeout',
  'frame-timeout',
  'channel-closed',
  'channel-error',
  'connection-failed',
  'invalid-message',
  'frame-paint',
  'direct-lost',
  'offer-network',
  'offer-unavailable',
  'offer-offline',
  'offer-reconnecting',
  'offer-timeout',
  'offer-rate-limited',
  'offer-failed',
  'offer-unknown',
]);

export function retryableScreenFailure(cause: ScreenFailureCause): boolean {
  return RETRYABLE.has(cause);
}

export function screenFailureCode(cause: ScreenFailureCause): string {
  return `screen.${cause}`;
}

/** A causa de uma oferta que não voltou com resposta: a recusa conhecida da API ou o tipo da falha do pedido. */
export function offerFailureCause(error: unknown): ScreenFailureCause {
  return offerRefusalOf(error) ?? `offer-${pcFailureOf(error).kind}`;
}

/**
 * O complemento do aviso de que o canal direto não abriu (sem ele a tela nem chega a ser pedida). Onde a causa tem o mesmo
 * sentido nos dois, o texto é o da falha da tela; as recusas da API têm texto próprio.
 */
export function directOpenDetail(cause: Exclude<DirectOpenCause, DirectOfferRefusal>): string {
  switch (cause) {
    case 'start-timeout':
      return $localize`:@@pc.screen.cause.direct-start:O PC não confirmou o canal direto a tempo.`;
    case 'offer-session':
      return $localize`:@@pc.screen.cause.direct-session:O servidor não reconheceu a sessão deste aparelho.`;
    case 'offer-unavailable':
      return $localize`:@@pc.screen.cause.direct-unavailable:O servidor está indisponível no momento.`;
    case 'offer-failed':
      return $localize`:@@pc.screen.cause.direct-offer:O pedido para abrir o canal direto não foi concluído.`;
    case 'access-lost':
      return $localize`:@@pc.screen.cause.direct-access:O acesso ao canal direto deste PC deixou de valer.`;
    default:
      return screenFailureDetail(cause);
  }
}

/** O complemento do aviso de falha, para as causas que não são uma recusa da API (essas têm texto próprio). */
export function screenFailureDetail(cause: ScreenFailureCause): string {
  switch (cause) {
    case 'setup':
    case 'local-offer':
      return $localize`:@@pc.screen.cause.browser:O navegador não conseguiu preparar a conexão.`;
    case 'scope-missing':
      return $localize`:@@pc.screen.cause.scope:O servidor não incluiu a tela nesta sessão.`;
    case 'remote-answer':
      return $localize`:@@pc.screen.cause.answer:O navegador não aceitou a resposta do PC.`;
    case 'auth-send':
    case 'request-send':
      return $localize`:@@pc.screen.cause.send:O pedido não pôde ser enviado ao PC.`;
    case 'open-timeout':
      return $localize`:@@pc.screen.cause.open-timeout:O canal direto com o PC não abriu a tempo.`;
    case 'clock-timeout':
      return $localize`:@@pc.screen.cause.clock-timeout:O PC não respondeu ao teste do canal direto.`;
    case 'start-timeout':
      return $localize`:@@pc.screen.cause.start-timeout:O PC não começou a enviar a imagem a tempo.`;
    case 'frame-timeout':
      return $localize`:@@pc.screen.cause.frame-timeout:O PC parou de responder.`;
    case 'channel-closed':
    case 'channel-error':
    case 'connection-failed':
      return $localize`:@@pc.screen.cause.connection:A conexão com o PC caiu.`;
    case 'invalid-message':
      return $localize`:@@pc.screen.cause.message:O PC enviou dados que o app não entendeu.`;
    case 'frame-paint':
      return $localize`:@@pc.screen.cause.paint:A imagem recebida não pôde ser desenhada.`;
    case 'direct-lost':
      return $localize`:@@pc.screen.cause.direct:O canal direto com o PC caiu.`;
    case 'access-lost':
      return $localize`:@@pc.screen.cause.access:A visualização da tela deixou de estar disponível.`;
    case 'offer-network':
      return $localize`:@@pc.screen.cause.network:Sem conexão com o servidor.`;
    default:
      return $localize`:@@pc.screen.cause.offer:O pedido para abrir a tela não foi concluído.`;
  }
}
