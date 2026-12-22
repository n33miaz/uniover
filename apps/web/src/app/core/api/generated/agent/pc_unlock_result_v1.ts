/* GERADO por `npm --prefix contracts run generate` — não editar. */

/**
 * Agente para API: o que o ajudante respondeu a cada prova de pc.unlock.proofs.v1, na mesma ordem. Sai antes do command.result.v1 do mesmo comando (correlationId = id do comando) e repete o requestId.
 */
export interface PcUnlockResultV1Message {
  v: 1;
  id: string;
  type: 'pc.unlock.result.v1';
  source: string;
  target: string;
  ts: string;
  correlationId: string;
  body: PcUnlockResultV1Body;
}
export interface PcUnlockResultV1Body {
  requestId: string;
  /**
   * Verdadeiro para a prova que abriu a conexão dela.
   *
   * @minItems 1
   * @maxItems 4
   */
  accepted:
    | [boolean]
    | [boolean, boolean]
    | [boolean, boolean, boolean]
    | [boolean, boolean, boolean, boolean];
}
