/* GERADO por `npm --prefix contracts run generate` — não editar. */

export type VacuumStateV1BodyControlsItemKind = 'switch' | 'choice' | 'info' | 'action';
/**
 * Onde o app o desenha.
 */
export type VacuumStateV1BodyControlsItemPlace = 'main' | 'comfort' | 'info';
/**
 * Ausente só em `action`. `null`: o robô não disse, ou disse algo que a tabela não tem.
 */
export type VacuumStateV1BodyControlsItemValue = boolean | number | string | null;

/**
 * Agente para API: o que o robô diz agora, com os mesmos campos que o plugin do app entrega. Sai antes do command.result.v1 do pedido (correlationId = id dele). O corpo é fechado e não tem campo para a chave, para o id no fabricante nem para o endereço.
 */
export interface VacuumStateV1Message {
  v: 1;
  id: string;
  type: 'vacuum.state.v1';
  source: string;
  target: string;
  ts: string;
  correlationId: string;
  body: VacuumStateV1Body;
}
export interface VacuumStateV1Body {
  robotId: string;
  /**
   * Um de cada `id`, na ordem da tabela.
   *
   * @minItems 1
   * @maxItems 32
   */
  controls: [VacuumStateV1BodyControlsItem, ...VacuumStateV1BodyControlsItem[]];
}
export interface VacuumStateV1BodyControlsItem {
  /**
   * O nome que `vacuum.command.v1` repete em `control`.
   */
  id: string;
  kind: VacuumStateV1BodyControlsItemKind;
  place: VacuumStateV1BodyControlsItemPlace;
  label: string;
  value?: VacuumStateV1BodyControlsItemValue;
  /**
   * As palavras que `value` pode ser, na ordem da tabela. Ausente quando ele não é uma palavra.
   *
   * @minItems 1
   * @maxItems 32
   */
  options?: [
    VacuumStateV1BodyControlsItemOptionsItem,
    ...VacuumStateV1BodyControlsItemOptionsItem[],
  ];
  /**
   * Ausente quando não há unidade; nunca `null`.
   */
  unit?: string;
}
export interface VacuumStateV1BodyControlsItemOptionsItem {
  id: string;
  label: string;
}
