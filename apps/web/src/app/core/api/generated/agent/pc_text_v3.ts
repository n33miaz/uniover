/* GERADO por `npm --prefix contracts run generate` — não editar. */

export type PcTextV3BodyKey = 'ENTER' | 'TAB';
export type PcTextV3BodyTarget = 'browser' | 'spotify' | 'vlc';

/**
 * API para agente: igual à `pc.text.v2` (apagar `erase` caracteres, digitar `text` e apertar `key`, nesta ordem e no mesmo toque no sistema), mas `text` pode levar quebra de linha (LF) e tabulação: é o texto colado com várias linhas, que chega inteiro num pedido em vez de um pedido por linha. O agente digita cada caractere em ordem e aperta Enter na quebra de linha e Tab na tabulação, cada aperto com a sua soltura no mesmo lote, então nenhuma tecla fica apertada entre um pedido e outro. CR e os demais caracteres de controle continuam proibidos (o app troca CRLF e CR por LF). `text` tem 1 a 200 caracteres. A API só a usa quando o texto tem LF ou Tab e só para o agente que declarou a capacidade `pc.text.v3`; para os demais o app manda as quebras como `key` da `pc.text.v2`, como sempre. `seq`, `epoch` e `target` como na `pc.text.v2`.
 */
export interface PcTextV3Message {
  v: 1;
  id: string;
  type: 'pc.text.v3';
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
  body: PcTextV3Body;
}
export interface PcTextV3Body {
  erase?: number;
  text?: string;
  key?: PcTextV3BodyKey;
  seq?: number;
  epoch?: string;
  target?: PcTextV3BodyTarget;
  /**
   * Só vai como `true`, e só a quem declara `pc.owner.v1`: o comando é da conta que pareou este PC. Sem o campo, o agente o trata como de outra conta (quem recebeu o PC, mesmo o administrador). Só vale o que vem da API: o canal direto recusa o campo num comando do celular.
   */
  owner?: true;
}
