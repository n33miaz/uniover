export interface TvRequest {
  readonly method: string;
  readonly path: string;
  readonly body: Record<string, unknown> | null;
  /** O `?tvId=` do pedido (`null` quando o app não o mandou). */
  readonly tvId: string | null;
}

/**
 * Uma TV do servidor de mentira (várias TVs). `state` e `shortcuts` são os dela; sem eles valem os do mock inteiro, o que
 * mantém todos os cenários de uma TV só como eram. `agentSlug` só chega a quem é dono da TV: aqui, o administrador e quem
 * pareou o PC dela (`ownPcs`).
 */
export interface MockTv {
  id: string;
  name: string;
  isDefault: boolean;
  agentSlug: string | null;
  kind: 'android' | 'samsung' | null;
  online: boolean;
  capabilities: string[];
  /** De quem é a TV, como a API de hoje diz; ausentes, como na de antes, vale o computador dela. */
  isOwner?: boolean;
  /** Registrada pelo app, sem computador; ausente vale que não. */
  appOnly?: boolean;
  away?: boolean;
  /** O nome que alguém digitou; `null`: o nome é automático. */
  nickname?: string | null;
  /** Quem a compartilhou e o fim do acesso (`null` ou ausente: sem fim). */
  sharedBy?: string;
  until?: string | null;
  /** Fechar apps em segundo plano na limpeza desta TV; ausente vale desligado, como na API. */
  allowBackgroundAppClosing?: boolean;
  /** Modo Foco e o fechamento dos outros apps nele; ausentes valem desligado, como na API. */
  focusModeEnabled?: boolean;
  focusClosesBackground?: boolean;
  /** Manutenção automática (Samsung); ausente vale ligada, como na API. */
  autoMaintenanceEnabled?: boolean;
  /** A TV Samsung esqueceu o UniOver e espera alguém escolher "Permitir" nela; ausente vale que não. */
  permissionNeeded?: boolean;
  /** As últimas limpezas, como `GET /tvs/{id}/cleanup-reports` devolve. */
  cleanupReports?: Record<string, unknown>[];
  /** O catálogo do Modo Foco guardado; ausente vale a lista de fábrica, como na API. */
  focusPackages?: string[];
  /** O histórico de comandos (o mais novo primeiro), como `GET /commands/recent?tvId=` devolve ao administrador. */
  history?: MockHistoryRow[];
  /** O elo desta TV na lista, como a API o manda; ausente, um servidor que ainda não o conta. */
  link?: MockTvState['link'];
  state?: MockTvState;
  shortcuts?: MockShortcut[];
}

export interface MockShareLink {
  id: string;
  tvId: string;
  /** O segredo do link, que vai no corpo de quem o aceita. */
  secret: string;
}

export interface MockHistoryRow {
  id: string;
  userId: string;
  command: string;
  detail: string | null;
  ok: boolean;
  errorCode: string | null;
  occurredAt: string;
}

/** A lista de fábrica do Modo Foco que a API devolve em `defaults` (a mesma do agente). */
export const FOCUS_DEFAULTS = [
  'com.google.android.youtube.tv',
  'com.netflix.ninja',
  'com.amazon.amazonvideo.livingroom',
];

export interface MockShortcut {
  id: string;
  position: number;
  package: string;
  tvLabel: string | null;
  customLabel: string | null;
  /** No controle (a fileira de atalhos): escolhido pelo dono e instalado. */
  enabled: boolean;
  /** O app está na TV. Só isso decide se ele abre: um app instalado e fora do controle também abre. */
  installed: boolean;
  /** Ausente nos atalhos antigos (o mock não preenche): a tela trata como "sem ícone". */
  iconDataUri?: string | null;
}

/** O que a limpeza da TV devolve: o relatório do agente (memória em MB, `null` quando não deu para ler). */
export interface MockCleanup {
  ok: true;
  latencyMs: number;
  closedApps: number;
  freedMb: number | null;
  memoryBeforeMb: number | null;
  memoryAfterMb: number | null;
  failedSteps: string[];
}

export interface MockTvState {
  power: string;
  volume: number | null;
  app: string | null;
  connection: string;
  agentOnline: boolean;
  /** A TV da conta tem agente vinculado (ausente vale sim, como na API antiga). */
  agentLinked?: boolean;
  updatedAt: string | null;
  /** Desde quando o agente está fora (a API só manda com ele fora): é o que confirma o "PC Desligado". */
  offlineSince?: string | null;
  /** A permissão do ADB que o agente conta (`granted`, `missing` ou `pending`); ausente: o agente não diz. */
  adbPermission?: string | null;
  /** O motivo do agente quando a permissão falta (`tv_forgot`, `never`...). */
  adbPermissionReason?: string | null;
  /** O elo entre a tela, o PC e a TV; ausente: um servidor que ainda não o manda. */
  link?: { version: number; state: string } | null;
}

/** Falha que a próxima chamada de comando devolve (e que se repete até o teste limpar). */
export interface MockFailure {
  readonly status: number;
  readonly kind: string;
  readonly extra?: Record<string, unknown>;
  readonly headers?: Record<string, string>;
}

export interface TvMock {
  readonly requests: TvRequest[];
  powerSchedule: { active: Record<string, unknown> | null; last: Record<string, unknown> | null };
  /**
   * Os pedidos que a API real recusaria com 403 por falta de permissão (o mock os recusa do mesmo jeito). A tela que
   * esconde o que a pessoa não pode nunca os faz: os testes de permissão afirmam que esta lista fica vazia.
   */
  readonly denied: TvRequest[];
  state: MockTvState;
  shortcuts: MockShortcut[];
  /**
   * As TVs do servidor. `null` (o padrão) é um servidor sem várias TVs: `GET /tvs` responde 404 e o app se comporta como
   * sempre. Com a lista, cada conta vê as que a regra de visibilidade da API manda (ver `visibleTvs`).
   */
  tvs: MockTv[] | null;
  /** As contas de cada TV (`tvId` para os ids das contas), como `GET/PUT /tvs/{id}/members`. */
  members: Record<string, string[]>;
  /** O nome de cada conta em `members`; um id sem nome aqui é uma conta que a API não soube nomear. */
  names: Record<string, string>;
  /** Os links de uso único que esperam alguém; aceitar tira o link daqui. */
  shareLinks: MockShareLink[];
  layouts: Record<string, Record<string, unknown>>;
  /** Enquanto houver uma promessa aqui, `GET /shortcuts` espera por ela (para ver a TV nova ainda sem atalhos). */
  shortcutsGate: Promise<void> | null;
  /** Falha de `/keys`, `/text`, `/power/off`, `/power/on`, `/launch`, `/refresh` e `/cleanup` (não de `/wake`). */
  commandFailure: MockFailure | null;
  /** Falha de `/wake`. */
  wakeFailure: MockFailure | null;
  /** Falha de `PUT /shortcuts/order` (a ordem dos atalhos); nada é gravado enquanto ela estiver aqui. */
  orderFailure: MockFailure | null;
  /** Enquanto houver uma promessa aqui, `PUT /shortcuts/order` espera por ela (para ver a ordem antes de o servidor responder). */
  orderGate: Promise<void> | null;
  /** Enquanto houver uma promessa aqui, `GET /state` espera por ela (para ver a tela "conectando"). */
  stateGate: Promise<void> | null;
  /** O que `POST /cleanup` responde quando dá certo. */
  cleanupResult: MockCleanup;
  /** Enquanto houver uma promessa aqui, `POST /cleanup` espera por ela (para ver o "Limpando…"). */
  cleanupGate: Promise<void> | null;
  /**
   * O que `POST /power/off` responde ao pedido com leitura (`{ "mode": "safe" }`) quando dá certo: o desligamento
   * confirmado ou a TV que já estava desligada. O pedido sem corpo, de antes, responde `sent`.
   */
  powerOffOutcome: 'off' | 'already_off';
  /** O que `POST /power/on` responde; `null` é o 202 de um agente que ainda não sabe ligar a TV. */
  powerOnOutcome: 'on' | 'already_on' | 'waking' | 'uncertain' | null;
  /** Enquanto houver uma promessa aqui, `POST /power/on` espera por ela (para ver a TV sendo ligada). */
  powerOnGate: Promise<void> | null;
  /** The same for `POST /power/off`. */
  powerOffGate: Promise<void> | null;
  /** Os PCs que a conta convidada da sessão pareou (`GET /config/agent`); a TV de cada um sai de `tvs`, se ela a vê. */
  ownPcs: { slug: string; name: string; online: boolean }[];
  /** As TVs que cada computador achou na rede dele, como `GET /tvs/nearby?agent=` devolve (sem entrada: lista vazia). */
  nearby: Record<string, { status: string; items: Record<string, unknown>[] }>;
  /** Enquanto houver uma promessa aqui, `GET /tvs/nearby` espera por ela (para ver o "Procurando TVs…"). */
  nearbyGate: Promise<void> | null;
  /**
   * O que `POST /permission/request` responde: `asked` (o aviso foi para a TV e, com `grantOnAsk`, o aceite já vale),
   * `unreachable` (a TV não respondeu), `unsupported` (computador antigo) ou `busy` (o aviso já está na TV).
   */
  permissionAnswer: 'asked' | 'unreachable' | 'standby' | 'unsupported' | 'busy';
  /** Com `asked`, a TV passa a reconhecer o UniOver na hora (a pessoa aceitou). */
  grantOnAsk: boolean;
  /**
   * O que `POST /pair` (o pareamento da Android TV, só do dono) responde: `ok`, `unreachable` (a TV não respondeu),
   * `unsupported` (computador antigo) ou `refused` (o código digitado não serviu; só no segundo passo).
   */
  pairAnswer: 'ok' | 'unreachable' | 'unsupported' | 'refused';
  /** Os corpos dos `POST /pair` recebidos, na ordem (o do primeiro passo é `{}`). */
  pairBodies(): Record<string, unknown>[];
  /**
   * O que `POST /settings/open` (abrir a tela de rede ou as configurações da TV) responde: `ok`, ou `unsupported` (o
   * agente da TV não abre essa tela, como a API faz com 409).
   */
  settingsAnswer: 'ok' | 'unsupported';
  /** A tela de cada `POST /settings/open` recebido, na ordem (`WIFI` ou `SETTINGS`). */
  settingsScreens(): string[];
  /** Pedidos de comando por rota (`/keys`, `/power/off`, ...). */
  count(path: string): number;
  /** O `mode` de cada `POST /power/off` recebido (`null` é o pedido de antes, sem corpo). */
  powerOffModes(): (string | null)[];
  keysSent(): string[];
}

export const HOT_STATE: MockTvState = {
  power: 'on',
  volume: 22,
  app: null,
  connection: 'hot',
  agentOnline: true,
  updatedAt: '2026-10-19T14:02:00Z',
};

export const SHORTCUTS: MockShortcut[] = [1, 2, 3].map((position) => ({
  id: `00000000-0000-4000-8000-00000000000${position}`,
  position,
  package: `exemplo.pacote.app${position}`,
  tvLabel: null,
  customLabel: null,
  enabled: true,
  installed: true,
}));
