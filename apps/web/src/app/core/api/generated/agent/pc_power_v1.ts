/* GERADO por `npm --prefix contracts run generate` — não editar. */

export type PcPowerV1BodyAction = 'LOCK' | 'SLEEP' | 'SHUTDOWN' | 'CANCEL_SHUTDOWN';

/**
 * API para agente: energia do PC. `LOCK` bloqueia a sessão; `SLEEP` suspende; `SHUTDOWN` agenda o desligamento com uma contagem cancelável no agente, que ao fim pede ao Windows sem forçar o fechamento dos programas, e `CANCEL_SHUTDOWN` cancela essa contagem. `countdownId` (opcional, só com `CANCEL_SHUTDOWN`) é o identificador da contagem que o app mostra (o `id` do comando que a agendou): o agente só cancela se a contagem em andamento for essa; com outra (ou nenhuma, ou a mesma já cancelada) não faz nada e responde recusado com o código `power_countdown_gone`. Sem o campo, cancela a que estiver em andamento. A API só o manda ao agente que declarou a capacidade `pc.power.cancel.v1` (depois de a API listá-la em `features`); a um anterior o cancelamento vai sem ele, e só quando a contagem pedida é a que a API sabe estar correndo naquele agente (outra é recusada sem enviar nada). `delaySeconds` (opcional, só com `SHUTDOWN`) agenda o desligamento para daqui a tantos segundos, de 60 a 86400: é a mesma contagem, com o mesmo identificador, presa à hora do relógio do PC. O aviso na tela abre só na última parte; um PC que passou da hora dormindo e acorda mais de 10 minutos atrasado não desliga (desfecho `lost`). Desligar já, reiniciar ou agendar de novo troca o agendamento que espera. A API só manda o campo ao agente que declarou a capacidade `pc.power.schedule.v1`. Quem confirma com a pessoa é o app e a API; fora essa contagem, o agente não repete nem adia nada.
 */
export interface PcPowerV1Message {
  v: 1;
  id: string;
  type: 'pc.power.v1';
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
  body: PcPowerV1Body;
}
export interface PcPowerV1Body {
  action: PcPowerV1BodyAction;
  countdownId?: string;
  delaySeconds?: number;
}
