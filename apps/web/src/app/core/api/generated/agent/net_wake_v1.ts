/* GERADO por `npm --prefix contracts run generate` — não editar. */

/**
 * API para agente: mande o pacote mágico (Wake-on-LAN) ao MAC dado, para acordar outro aparelho da mesma rede local. O corpo leva só o MAC: o agente manda apenas para a difusão das próprias redes locais, nunca a um endereço vindo da API. Responde com command.result.v1 (ok: o pacote saiu, sem garantia de que o aparelho acordou; erros invalid_mac, wake_rate_limited, no_local_network, wake_failed). Só vai a quem declara a capacidade net.wake.v1.
 */
export interface NetWakeV1Message {
  v: 1;
  id: string;
  type: 'net.wake.v1';
  source: string;
  target: string;
  ts: string;
  correlationId: string | null;
  body: NetWakeV1Body;
}
export interface NetWakeV1Body {
  /**
   * MAC do aparelho a acordar, seis pares hexadecimais separados por dois-pontos.
   */
  mac: string;
}
