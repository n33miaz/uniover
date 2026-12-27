/* eslint-disable */
/* GERADO por `npm --prefix contracts run generate` — não editar. */

/**
 * API para agente: liga a TV a pedido de uma pessoa. Só é enviada a agente que declara a capacidade tv.power.on.v1. O agente lê a energia antes e nunca envia a tecla sem ler que a TV está desligada. O resultado é command.result.v1: ok=true significa que a TV confirmou que ligou; ok=false usa em error.code um destes: already_on (já estava ligada), waking (fora da rede: o sinal de ligar saiu, sem esperar a TV) ou uncertain (energia não lida ou não confirmada); outro código é falha.
 */
export interface TvPowerOnV1Message {
  v: 1;
  id: string;
  type: 'tv.power.on.v1';
  source: string;
  target: string;
  ts: string;
  correlationId: string | null;
  body: TvPowerOnV1Body;
}
export interface TvPowerOnV1Body {}
