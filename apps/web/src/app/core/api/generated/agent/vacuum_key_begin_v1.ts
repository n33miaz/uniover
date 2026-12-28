/* GERADO por `npm --prefix contracts run generate` — não editar. */

/**
 * API para agente: começa a entrega da chave de um robô a este PC. O agente cria um par P-256 só para ela, em memória, que vale 5 minutos e um uso, mostra o código na tela do PC e manda vacuum.key.offer.v1 antes do command.result.v1.
 */
export interface VacuumKeyBeginV1Message {
  v: 1;
  id: string;
  type: 'vacuum.key.begin.v1';
  source: string;
  target: string;
  ts: string;
  correlationId: string | null;
  body: VacuumKeyBeginV1Body;
}
export interface VacuumKeyBeginV1Body {
  transferId: string;
  robotId: string;
  /**
   * O nome que a pessoa deu ao robô, só para a janela do PC.
   */
  name: string;
}
