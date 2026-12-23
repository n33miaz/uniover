/* GERADO por `npm --prefix contracts run generate` — não editar. */

/**
 * Agente para API: o tamanho do arquivo e de onde o agente vai mandar. `offset` é o pedido quando o arquivo é o mesmo do começo desta busca, ou 0 quando ele mudou ou o agente não tem como saber: o app descarta o que tinha. Responde a `pc.files.get.begin.v1` (`correlationId`).
 */
export interface PcFilesGetReadyV1Message {
  v: 1;
  id: string;
  type: 'pc.files.get.ready.v1';
  source: string;
  target: string;
  ts: string;
  correlationId: string;
  body: PcFilesGetReadyV1Body;
}
export interface PcFilesGetReadyV1Body {
  transferId: string;
  /**
   * Quantidade de bytes. O teto do esquema é o maior inteiro exato em JavaScript; o limite de verdade é o ajuste do agente.
   */
  size: number;
  /**
   * Quantidade de bytes. O teto do esquema é o maior inteiro exato em JavaScript; o limite de verdade é o ajuste do agente.
   */
  offset: number;
  at: string;
}
