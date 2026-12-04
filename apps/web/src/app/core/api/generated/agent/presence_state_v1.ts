/* GERADO por `npm --prefix contracts run generate` — não editar. */

/**
 * A sessão do usuário no PC. `none`: ninguém entrou no Windows. `open`: há uma sessão ativa e desbloqueada. `locked`: há sessão, mas bloqueada ou desconectada (troca de usuário, RDP desconectado).
 */
export type PresenceStateV1BodySession = 'none' | 'open' | 'locked';
/**
 * O agente da sessão. `running`: o agente pareado está no ar numa sessão. `stopped`: não está. `unknown`: o serviço não conseguiu saber.
 */
export type PresenceStateV1BodyAgent = 'running' | 'stopped' | 'unknown';

/**
 * Serviço de presença para API, só pela rota de presença e com o token de presença: o estado do PC antes e depois do logon. Sai ao conectar, quando o estado muda e a cada intervalo, como batimento. É a única mensagem do canal de presença; a API nunca manda nada por ele. correlationId é nulo.
 */
export interface PresenceStateV1Message {
  v: 1;
  id: string;
  type: 'presence.state.v1';
  source: string;
  target: string;
  ts: string;
  correlationId: null;
  body: PresenceStateV1Body;
}
export interface PresenceStateV1Body {
  /**
   * Segundos inteiros desde que o Windows ligou (`GetTickCount64`), como o `uptimeSeconds` do `agent.hello.v1`. A API calcula "ligado desde" com o próprio relógio e guarda só em memória.
   */
  uptimeSeconds: number;
  session: PresenceStateV1BodySession;
  agent: PresenceStateV1BodyAgent;
  /**
   * Versão do serviço de presença (o pacote e, depois do mais, o commit), para a manutenção: a atualização automática do agente não troca o serviço.
   */
  serviceVersion: string;
}
