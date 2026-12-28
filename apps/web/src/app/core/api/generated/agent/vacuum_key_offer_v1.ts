/* GERADO por `npm --prefix contracts run generate` — não editar. */

/**
 * Agente para API: a chave pública desta entrega. Sai antes do command.result.v1 de vacuum.key.begin.v1 (correlationId = id do comando). O código não vai: só a tela do PC o mostra.
 */
export interface VacuumKeyOfferV1Message {
  v: 1;
  id: string;
  type: 'vacuum.key.offer.v1';
  source: string;
  target: string;
  ts: string;
  correlationId: string;
  body: VacuumKeyOfferV1Body;
}
export interface VacuumKeyOfferV1Body {
  transferId: string;
  /**
   * O ponto P-256 sem compressão (65 bytes, o primeiro é 04) em base64 padrão, com preenchimento.
   */
  publicKey: string;
}
