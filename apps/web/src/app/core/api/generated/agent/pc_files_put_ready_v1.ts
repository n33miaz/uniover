/* GERADO por `npm --prefix contracts run generate` — não editar. */

/**
 * Agente para API: `offset` é quanto do envio já está guardado e conferido no PC, e o app continua dali. Igual ao tamanho, não falta nada e o arquivo já está com o nome final. `missingBytes` só vem quando não cabe: o que falta de espaço no disco; nada é aberto e o resultado é o erro `no_space`. Responde a `pc.files.put.begin.v1` (`correlationId`).
 */
export interface PcFilesPutReadyV1Message {
  v: 1;
  id: string;
  type: 'pc.files.put.ready.v1';
  source: string;
  target: string;
  ts: string;
  correlationId: string;
  body: PcFilesPutReadyV1Body;
}
export interface PcFilesPutReadyV1Body {
  transferId: string;
  /**
   * Quantidade de bytes. O teto do esquema é o maior inteiro exato em JavaScript; o limite de verdade é o ajuste do agente.
   */
  offset: number;
  missingBytes?: number;
  at: string;
}
