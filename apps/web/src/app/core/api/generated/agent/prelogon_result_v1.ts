/* GERADO por `npm --prefix contracts run generate` — não editar. */

/**
 * Só na recusa. `not_ready`: o modo está fechado. `busy`: já há uma conexão em andamento. `proof`: a prova não vale. `failed`: a conexão não pôde ser montada.
 */
export type PrelogonResultV1BodyReason = 'not_ready' | 'busy' | 'proof' | 'failed';

/**
 * Serviço da tela de entrada para API: se a conexão foi liberada. correlationId é o id da mensagem respondida: prelogon.proof.v1 ou, quando a conexão é recusada antes da prova, prelogon.offer.v1. O fim de uma conexão liberada aparece em prelogon.state.v1.
 */
export interface PrelogonResultV1Message {
  v: 1;
  id: string;
  type: 'prelogon.result.v1';
  source: string;
  target: string;
  ts: string;
  correlationId: string;
  body: PrelogonResultV1Body;
}
export interface PrelogonResultV1Body {
  sessionId: string;
  /**
   * Verdadeiro só quando o ajudante aceitou a prova.
   */
  accepted: boolean;
  reason?: PrelogonResultV1BodyReason;
}
