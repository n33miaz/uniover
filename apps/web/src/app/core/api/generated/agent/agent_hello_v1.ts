/* GERADO por `npm --prefix contracts run generate` — não editar. */

export type AgentHelloV1BodyCapabilitiesItem =
  | 'transport.keepalive.v1'
  | 'transport.restart.v1'
  | 'transport.swap.v1'
  | 'agent.handover.v1'
  | 'command.once.v1'
  | 'agent.logs.v1'
  | 'agent.maintenance.v1'
  | 'agent.diagnostics.v1'
  | 'tv.cleanup.automatic.v1'
  | 'tv.light-settings.v1'
  | 'tv.focus-closes-background.v1'
  | 'tv.focus-catalog.v1'
  | 'tv.maintenance.v1'
  | 'tv.remote'
  | 'tv.adb'
  | 'tv.kind.android'
  | 'tv.kind.samsung'
  | 'tv.kind.roku'
  | 'tv.key.v3'
  | 'tv.power.off.v1'
  | 'tv.power.on.v1'
  | 'tv.livre.v1'
  | 'tv.livre.v2'
  | 'tv.livre.sleep-no-install.v1'
  | 'tv.livre.notice.v1'
  | 'tv.permission.v1'
  | 'tv.permission.lease.v1'
  | 'tv.access.v1'
  | 'tv.access.v2'
  | 'tv.pair.v1'
  | 'tv.discovery.v1'
  | 'tv.select.v1'
  | 'tv.target.v1'
  | 'tv.power.on.target.v1'
  | 'tv.power.off.target.v1'
  | 'tv.presence.v1'
  | 'tv.settings.open.v1'
  | 'tv.inputs.v1'
  | 'tv.text.v1'
  | 'tv.adb.rebind.v1'
  | 'tv.key.INPUT'
  | 'tv.key.INFO'
  | 'tv.key.GUIDE'
  | 'tv.key.TOOLS'
  | 'tv.key.CHANNEL_LIST'
  | 'tv.key.PREVIOUS_CHANNEL'
  | 'tv.key.EXIT'
  | 'tv.key.PLAY'
  | 'tv.key.PAUSE'
  | 'tv.key.STOP'
  | 'tv.key.REWIND'
  | 'tv.key.FAST_FORWARD'
  | 'tv.key.RED'
  | 'tv.key.GREEN'
  | 'tv.key.YELLOW'
  | 'tv.key.BLUE'
  | 'tv.key.SUBTITLE'
  | 'tv.key.ASPECT'
  | 'tv.key.SLEEP'
  | 'tv.key.E_MANUAL'
  | 'pc.control.v1'
  | 'pc.key.v2'
  | 'pc.rtc.v1'
  | 'tv.rtc.v1'
  | 'pc.rtc.reconcile.v1'
  | 'pc.screen.v1'
  | 'pc.screen.blocks.v1'
  | 'pc.abs.v1'
  | 'pc.text.v2'
  | 'pc.text.v3'
  | 'pc.click.v2'
  | 'pc.pointer.zoom.v1'
  | 'pc.volume.v1'
  | 'pc.power.v2'
  | 'pc.power.hibernate.v1'
  | 'pc.power.cancel.v1'
  | 'pc.power.outcome.ack.v1'
  | 'pc.power.lid.v1'
  | 'pc.power.schedule.v1'
  | 'pc.media.state.v1'
  | 'pc.clipboard.v1'
  | 'pc.op.v1'
  | 'pc.device.v1'
  | 'pc.target.v1'
  | 'pc.owner.v1'
  | 'pc.unlock.v1'
  | 'pc.mouse.v1'
  | 'pc.files.v1'
  | 'pc.files.access.v1'
  | 'net.wake.v1'
  | 'vacuum.v1';
/**
 * What BitLocker asks for on the OS volume before Windows starts: `none` (nothing, also with only the TPM or without BitLocker), `pin`, `password`, `usb` or `unknown` (not read). Never a key, a password or a protector ID. Only for an API that lists `agent.hello.startup_protector` in `features`.
 */
export type AgentHelloV1BodyStartupProtector = 'none' | 'pin' | 'password' | 'usb' | 'unknown';
export type AgentHelloV1BodyTvKind = 'android' | 'samsung' | 'roku';
export type AgentHelloV1BodyUpdateOutcome =
  'not_checked' | 'updating' | 'updated' | 'up_to_date' | 'failed' | 'blocked' | 'rolled_back';

/**
 * Agente para API ao conectar: versão do agente, capacidades e, opcionalmente, o que a manutenção remota mostra (sistema do PC, a TV que ele controla e o estado da auto-atualização).
 */
export interface AgentHelloV1Message {
  v: 1;
  id: string;
  type: 'agent.hello.v1';
  source: string;
  target: string;
  ts: string;
  correlationId: string | null;
  body: AgentHelloV1Body;
}
export interface AgentHelloV1Body {
  agentVersion: string;
  instanceId?: string;
  /**
   * A execução nova pede que a anterior encerre sem tentar reconectar; exige o instanceId.
   */
  handover?: boolean;
  /**
   * O serverInstance do api.restart.v1: só vai na conexão candidata aberta por causa do aviso, junto de handover e instanceId. A instância cujo id é este recusa a candidata com 1012 (o agente ainda alcançou a que vai sair e tenta de novo).
   */
  swapFrom?: string;
  capabilities: AgentHelloV1BodyCapabilitiesItem[];
  os?: string;
  /**
   * Segundos inteiros desde que o sistema do PC ligou (no Windows, `GetTickCount64`). A API calcula "ligado desde" com o próprio relógio e guarda só em memória. Só vai à API que lista `agent.hello.uptime` em `features`.
   */
  uptimeSeconds?: number;
  /**
   * O MAC que outro aparelho da mesma rede mira para acordar este PC (Wake-on-LAN): seis pares hexadecimais separados por dois-pontos, da placa de rede real em uso (o cabo tem preferência). Sem placa que sirva, o campo não vai. Só vai à API que lista `agent.hello.wake_mac` em `features`.
   */
  wakeMac?: string;
  startupProtector?: AgentHelloV1BodyStartupProtector;
  pcMouse?: AgentHelloV1BodyPcMouse;
  tv?: AgentHelloV1BodyTv;
  update?: AgentHelloV1BodyUpdate;
}
/**
 * Os ajustes do mouse do Windows deste PC, só lidos (nunca alterados): `acceleration` é o "aprimorar a precisão do ponteiro" e `speed` a velocidade do ponteiro (1 a 20; 10 é o padrão do Windows). O Windows já os aplica ao movimento que o agente manda; o app os mostra e segue a aceleração quando a pessoa não escolheu. Só vai com a capacidade `pc.mouse.v1` (que o agente só declara depois de a API listá-la em `features`).
 */
export interface AgentHelloV1BodyPcMouse {
  acceleration: boolean;
  speed: number;
}
export interface AgentHelloV1BodyTv {
  kind: AgentHelloV1BodyTvKind;
  host: string;
}
export interface AgentHelloV1BodyUpdate {
  outcome: AgentHelloV1BodyUpdateOutcome;
  installedSha?: string;
  installedAt?: string;
  latestSha?: string;
  checkedAt?: string;
  nextCheckAt?: string;
  reason?: string;
  blockedSha?: string;
  previousSha?: string;
  rolledBack?: boolean;
}
