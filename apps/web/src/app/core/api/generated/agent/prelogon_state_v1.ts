/* GERADO por `npm --prefix contracts run generate` — não editar. */

/**
 * `ready`: ninguém entrou no Windows e uma conexão pode ser pedida. `connected`: há uma conexão em andamento. `closed`: nenhuma conexão é aceita, e `reason` diz por quê.
 */
export type PrelogonStateV1BodyState = 'ready' | 'connected' | 'closed';
/**
 * Só com `closed`. `off`: o modo está desligado no PC. `lock_invalid`: a trava do PC falta ou não vale. `signed_in`: alguém entrou no Windows, mesmo com a sessão desconectada. `unknown`: não deu para saber se alguém entrou, e na dúvida o modo fica fechado. `unavailable`: a tela de entrada não pode ser atendida agora.
 */
export type PrelogonStateV1BodyReason =
  'off' | 'lock_invalid' | 'signed_in' | 'unknown' | 'unavailable';

/**
 * Serviço da tela de entrada para API, só pela rota dele (ADR 0046): diz se o PC aceita agora uma conexão antes do primeiro logon. Sai ao conectar, quando o estado muda e a cada intervalo, como batimento. É a única mensagem que não depende de confirmação. correlationId é nulo.
 */
export interface PrelogonStateV1Message {
  v: 1;
  id: string;
  type: 'prelogon.state.v1';
  source: string;
  target: string;
  ts: string;
  correlationId: null;
  body: PrelogonStateV1Body;
}
export interface PrelogonStateV1Body {
  state: PrelogonStateV1BodyState;
  reason?: PrelogonStateV1BodyReason;
  /**
   * Versão do serviço da tela de entrada, no formato da `serviceVersion` de `presence.state.v1`.
   */
  serviceVersion: string;
}
