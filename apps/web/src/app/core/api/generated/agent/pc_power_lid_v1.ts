/* GERADO por `npm --prefix contracts run generate` — não editar. */

export type PcPowerLidV1BodyAction = 'nothing' | 'sleep' | 'hibernate';
export type PcPowerLidV1BodyAction1 = 'nothing' | 'sleep' | 'hibernate';

/**
 * API para agente: o que o PC faz quando a tampa do notebook fecha. `ac` (na tomada) e `dc` (na bateria) trocam a escolha do plano de energia em uso; os dois são opcionais, e o que não vem fica como está. Sem nenhum dos dois, só lê. `nothing`: o PC segue ligado (a tela apaga com a tampa fechada); `sleep`: suspende; `hibernate`: hiberna. O agente manda `pc.power.lid.state.v1` com o que o Windows diz valer agora (com o `correlationId` deste pedido) e só depois responde `command.result.v1`; erros: `unsupported`, `invalid_lid_action`, `lid_not_applied` (o Windows não aceitou, ou outra regra dele prevalece), `lid_not_read` e `failed`. Nada muda antes de a pessoa escolher. A API só a usa para o agente que declarou a capacidade `pc.power.lid.v1`, que ele só declara num PC com tampa e depois de a API listá-la em `features`.
 */
export interface PcPowerLidV1Message {
  v: 1;
  id: string;
  type: 'pc.power.lid.v1';
  source: string;
  target: string;
  ts: string;
  correlationId: string | null;
  /**
   * Identificador da operação (opcional): o mesmo do pedido HTTP que originou o comando (`X-Operation-Id`), um por toque. Liga o registro da API ao do agente, e um agente que declara `command.once.v1` faz uma vez só dois comandos com o mesmo identificador e responde aos dois (o navegador repete um pedido sozinho quando a conexão acaba sem resposta). Nos comandos `pc.*` que não são o movimento do mouse só vai a um agente que declarou `pc.op.v1`; nos da TV e na rolagem do mouse, só a um que declarou `command.once.v1` (o esquema de um agente anterior é fechado e recusaria a mensagem inteira). O movimento puro nunca o leva. Nunca leva texto, teclas nem coordenadas: é só um código.
   */
  operationId?: string;
  /**
   * O aparelho do app que originou o comando do PC (opcional): um código estável da sessão (a família da sessão do app). Vem junto com `deviceName`, o nome para mostrar ao dono na pergunta "Permitir que <nome> controle este PC?". Só vai a um agente que declarou a capacidade `pc.device.v1` (a aprovação de aparelho novo no PC) e vale também para a oferta do canal direto: o canal herda o aparelho da oferta.
   */
  deviceId?: string;
  /**
   * O nome do aparelho para a pergunta de aprovação no PC (ver `deviceId`): até 60 caracteres, sem texto de controle.
   */
  deviceName?: string;
  body: PcPowerLidV1Body;
}
export interface PcPowerLidV1Body {
  ac?: PcPowerLidV1BodyAction;
  dc?: PcPowerLidV1BodyAction1;
}
