/* GERADO por `npm --prefix contracts run generate` — não editar. */

/**
 * API para agente: volume absoluto do PC. `level` (opcional, 0 a 100): o nível do volume principal do dispositivo de saída padrão, em porcentagem (o Windows o guarda como fração, então 37 vira 0,37). `muted` (opcional): liga ou desliga o mudo, sem alternar (repetir o mesmo valor não muda nada). Pelo menos um dos dois; juntos, o nível entra antes do mudo. O mudo e o nível são independentes: mudar o nível não desliga o mudo. Responde com `command.result.v1`; depois de executar, o agente avisa o nível de agora em `pc.volume.state.v1`. As teclas de volume relativas (`pc.media.v1`) seguem valendo. A API só a usa para o agente que declarou a capacidade `pc.volume.v1` (depois de a API listá-la em `features`); para um agente sem ela o pedido volta como 409 `pc-key-unsupported`, sem enviar nada. `seq` (opcional) numera os pedidos de entrada pela nuvem em ordem crescente (um contador só para o clique, a tecla, o texto, a mídia, o zoom e o volume, durante a vida da página; o movimento tem a numeração própria dele): o agente o compara com o último número que o app declara no canal direto para saber se um pedido da nuvem é anterior à troca de caminho (e por isso não fecha o canal) ou é novo. A API só o repassa a um agente que declara `pc.rtc.v1`. `epoch` (opcional) identifica a vida da página que numerou o pedido: 16 caracteres hexadecimais aleatórios, sorteados quando a página abre. Sem ela o `seq` não diz de qual página vem (uma página reaberta recomeça a contagem), então o agente só trata o pedido como anterior à troca de caminho quando a época é a mesma que o app declarou no canal direto. A API só a repassa a um agente que declara `pc.rtc.v1`.
 */
export interface PcVolumeV1Message {
  v: 1;
  id: string;
  type: 'pc.volume.v1';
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
  body: PcVolumeV1Body;
}
export interface PcVolumeV1Body {
  level?: number;
  muted?: boolean;
  seq?: number;
  epoch?: string;
}
