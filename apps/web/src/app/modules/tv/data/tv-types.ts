import type { TvKeyV3BodyKey, TvWatchdogV1Body } from '../../../core/api/generated/agent';
import type { components } from '../../../core/api/generated/schema';

/** Teclas que o controle envia por `/keys`. `POWER` não está aqui: desligar tem rota e botão próprios. */
export type TvKey = Exclude<TvKeyV3BodyKey, 'POWER'>;

/** Atalho como a API entrega (tipo gerado do OpenAPI). */
export type TvShortcut = components['schemas']['TvShortcut'];

/** O que a limpeza da TV fez, como o agente relatou (tipo gerado do OpenAPI). */
export type TvCleanupResult = components['schemas']['TvCleanupOk'];

type TvStateDto = components['schemas']['TvState'];

/**
 * `hot`: sessão aberta · `hibernating`: controle dormindo (não é "TV desligada") · `disconnected`: sem sessão · `waking`:
 * o agente está abrindo a sessão e a TV ainda não respondeu (acordando do standby; passageiro, nunca é erro) ·
 * `unknown`: um valor que esta versão do app não conhece (uma API mais nova); vale como "reconectando", nunca como queda.
 */
export type TvConnection =
  'hot' | 'hibernating' | 'disconnected' | 'not_paired' | 'waking' | 'unknown';
export type TvPower = 'on' | 'off' | 'unknown';

/**
 * A permissão do ADB na TV, como o agente a conta (`tv.state.v1`): `granted` (a TV aceitou o UniOver), `missing` (o agente
 * não usa o ADB sem a pessoa pedir) ou `pending` (o aviso está na tela da TV esperando o aceite).
 */
export type AdbPermission = 'granted' | 'missing' | 'pending';

/**
 * Avisos de ligar a TV pela rede (só TV TCL, `tv.state.v1`): `screenless_off` é o "Screenless service" desligado na TV;
 * `replug` é ligar pela rede que ficou sem resposta, numa TV que liga sozinha quando a energia volta.
 */
export type TvWakeHint = 'screenless_off' | 'replug';

const LINK_STATES = [
  'pc_offline',
  'tv_off',
  'tv_standby',
  'tv_sleep',
  'tv_unresponsive',
  'ready',
] as const;

/** A versão dos valores de `link.state` que esta tela entende; ela só sobe na API com mudança incompatível. */
const LINK_VERSION = 1;

/**
 * Em que ponto o caminho tela → PC → TV está, como a API o publica (`link.state`). `unknown` é um valor ou uma versão que
 * esta versão do app não conhece: vale como "sem elo confirmado".
 */
export type TvLinkState = (typeof LINK_STATES)[number] | 'unknown';

/** O estado já normalizado: o gerador tipa `volume` como número ou texto e `connection`/`power` como texto livre. */
export interface TvState {
  readonly power: TvPower;
  readonly volume: number | null;
  readonly app: string | null;
  readonly connection: TvConnection;
  readonly agentOnline: boolean;
  readonly updatedAt: string | null;
  /** Desde quando o agente está fora (a API sabe; vem só com ele fora). */
  readonly offlineSince?: string | null;
  /** A permissão do ADB; `null` quando o agente não diz (Samsung, agente antigo, ADB ainda sem resposta). */
  readonly adbPermission?: AdbPermission | null;
  /** O motivo do agente quando a permissão falta (`tv_forgot`: a TV esqueceu uma que tinha dado); texto curto e fixo. */
  readonly adbPermissionReason?: string | null;
  /** Os avisos de ligar pela rede; ausente quando não há nada a avisar (ou o agente está fora). */
  readonly wakeHints?: readonly TvWakeHint[];
  /** O elo entre a tela, o PC e a TV; ausente ou `null` quando não há um valor da API para mostrar. */
  readonly link?: TvLinkState | null;
}

/** Tipo da TV, como o agente a declara: muda o que o controle oferece (a Samsung não tem teclado nem limpeza). */
export type TvKind = 'android' | 'samsung' | 'roku';
const TV_KINDS: readonly TvKind[] = ['android', 'samsung', 'roku'];
/** O tipo da TV, se for um dos conhecidos. */
export function tvKind(value: unknown): TvKind | null {
  return TV_KINDS.find((kind) => kind === value) ?? null;
}

/**
 * Uma TV da lista `GET /api/v1/tv/tvs` (só as que a conta vê). O tipo é local porque o contrato gerado ainda não traz
 * esta rota; `agentSlug` só vem para o administrador. `capabilities` repete o que o agente anunciou ao conectar:
 * com ele desligado a lista vem vazia (e `kind` nulo), e isso quer dizer "não sei", nunca "não suporta".
 */
export interface TvSummary {
  readonly id: string;
  readonly name: string;
  readonly nickname?: string | null;
  readonly brand?: string;
  readonly model?: string;
  readonly standardName?: string;
  readonly link?: TvLinkState | null;
  readonly isDefault: boolean;
  readonly agentSlug: string | null;
  readonly kind: TvKind | null;
  readonly online: boolean;
  readonly capabilities: readonly string[];
  /** A limpeza desta TV pode fechar apps em segundo plano; desligado, ela só alivia a memória. */
  readonly allowBackgroundAppClosing?: boolean;
  /** There is no PC behind it: only the app reaches it, on a phone in the network of the TV. */
  readonly appOnly?: boolean;
  /** It has a PC, which is on another TV now. Goes with `appOnly`. */
  readonly away?: boolean;
  /** The TV did not accept its PC yet, or no longer does. */
  readonly permissionNeeded?: boolean;
  /** Only for the owner: the TV of a PC that was proven to be this same one, which has no PC. */
  readonly sameAs?: string;
  /** `false`: somebody shared it with this account. Absent when the API does not say. */
  readonly isOwner?: boolean;
  /** The first instant without a TV that a family shares; absent, no end. */
  readonly until?: string;
  /** The name of who shares it through a family; absent for any other TV. */
  readonly sharedBy?: string;
  /** The records without a PC that the owner joined to this TV: whatever this device keeps by their ids is of this one. */
  readonly joinedFrom?: readonly string[];
}

/** A TV pode ser escolhida agora: o agente dela está ligado e o PC alcança a TV (os nomes curtos só contam estas). */
export function availableTv(tv: TvSummary): boolean {
  return tv.online && tv.link !== 'pc_offline' && tv.link !== 'tv_unresponsive';
}

/** O que uma TV pode ou não oferecer no controle. */
export type TvFeature = 'cleanup' | 'text' | 'apps';

/** Capacidades que o agente anuncia no `agent.hello` e que a web usa para decidir o que mostrar. */
export const TV_CAPABILITY = {
  adb: 'tv.adb',
  powerOff: 'tv.power.off.v1',
  settingsOpen: 'tv.settings.open.v1',
  text: 'tv.text.v1',
} as const;

/** As telas de configurações que o app pede à TV: a lista fechada do contrato HTTP (tipo gerado do OpenAPI). */
export type TvSettingsScreen = NonNullable<components['schemas']['TvSettingsScreen']>;

/**
 * O que o servidor respondeu ao pedido de desligar: `off` (o agente leu a TV ligada, apertou `POWER` uma vez e confirmou),
 * `already_off` (leu a TV desligada e não enviou tecla nenhuma) ou `sent` (agente que não confirma: a tecla foi entregue e
 * só). Resposta sem o campo, de um servidor mais antigo, vale `sent`.
 */
export type TvPowerOffOutcome = 'sent' | 'off' | 'already_off';

export function parsePowerOffOutcome(value: unknown): TvPowerOffOutcome {
  const outcome = (value as { outcome?: unknown } | null)?.outcome;
  return outcome === 'off' || outcome === 'already_off' ? outcome : 'sent';
}

/**
 * O agente desta TV declarou saber desligar com leitura (`tv.power.off.v1`)? Aqui, sem a lista de capacidades (agente
 * desligado, servidor sem a lista), vale "não": pedir o desligamento com leitura a quem não o conhece não adianta, e o
 * pedido de antes continua servindo.
 */
export function tvCanPowerOffSafely(tv: TvSummary | null): boolean {
  return tv?.capabilities.includes(TV_CAPABILITY.powerOff) === true;
}

/**
 * O agente desta TV declarou a tecla (`tv.key.INPUT`)? Só vale o que ele declarou: sem a lista de capacidades (agente
 * desligado) a linha que depende da tecla não aparece.
 */
export function tvDeclaresKey(tv: TvSummary | null, key: string): boolean {
  return tv?.capabilities.includes(`tv.key.${key}`) === true;
}

/**
 * O agente desta TV declarou abrir a tela de rede e as configurações (`tv.settings.open.v1`)? Só a Android TV declara (é uma
 * tela do Android pelo ADB). Como no desligamento com leitura, sem a lista de capacidades vale "não": pedir a quem não a
 * conhece não adianta, e as linhas simplesmente não aparecem.
 */
export function tvCanOpenSettings(tv: TvSummary | null): boolean {
  return tv?.capabilities.includes(TV_CAPABILITY.settingsOpen) === true;
}

/**
 * A TV oferece o recurso? Sem lista de TVs, ou com a TV sem capacidades nem tipo (agente desligado: a API não sabe o que
 * ele faz), vale "sim": esconder por falta de informação tiraria os botões de quem só está com o agente fora do ar.
 * - limpeza: pede o canal ADB (`tv.adb`), que a Samsung não tem;
 * - apps: a Samsung os abre pelo canal próprio dela; a Android, pelo ADB;
 * - texto: a Samsung só com o agente que declara `tv.text.v1` (o anterior recusa); as outras sempre digitaram.
 */
export function tvSupports(tv: TvSummary | null, feature: TvFeature): boolean {
  if (!tv || (tv.capabilities.length === 0 && tv.kind === null)) return true;
  switch (feature) {
    case 'cleanup':
      return tv.capabilities.includes(TV_CAPABILITY.adb);
    case 'apps':
      return (
        tv.kind === 'samsung' || tv.kind === 'roku' || tv.capabilities.includes(TV_CAPABILITY.adb)
      );
    case 'text':
      return tv.kind !== 'samsung' || tv.capabilities.includes(TV_CAPABILITY.text);
  }
}

/** Reads one TV of the API; `null` without the minimum. */
export function parseTv(value: unknown): TvSummary | null {
  if (!value || typeof value !== 'object') return null;
  const dto = value as Record<string, unknown>;
  if (typeof dto['id'] !== 'string' || dto['id'] === '' || typeof dto['name'] !== 'string') {
    return null;
  }
  const capabilities = Array.isArray(dto['capabilities'])
    ? dto['capabilities'].filter((item): item is string => typeof item === 'string')
    : [];
  return {
    id: dto['id'],
    name: dto['name'],
    ...(typeof dto['standardName'] === 'string' && {
      standardName: dto['standardName'],
      nickname: typeof dto['nickname'] === 'string' ? dto['nickname'] : null,
    }),
    ...(typeof dto['brand'] === 'string' && { brand: dto['brand'] }),
    ...(typeof dto['model'] === 'string' && { model: dto['model'] }),
    ...(dto['link'] && typeof dto['link'] === 'object' ? { link: toLink(dto['link']) } : {}),
    isDefault: dto['isDefault'] === true,
    agentSlug: typeof dto['agentSlug'] === 'string' ? dto['agentSlug'] : null,
    kind: tvKind(dto['kind']),
    online: dto['online'] === true,
    capabilities,
    allowBackgroundAppClosing: dto['allowBackgroundAppClosing'] === true,
    ...(dto['appOnly'] === true && { appOnly: true }),
    ...(dto['away'] === true && { away: true }),
    ...(dto['permissionNeeded'] === true && { permissionNeeded: true }),
    ...(typeof dto['sameAs'] === 'string' && { sameAs: dto['sameAs'] }),
    ...(typeof dto['isOwner'] === 'boolean' && { isOwner: dto['isOwner'] }),
    ...(typeof dto['until'] === 'string' && { until: dto['until'] }),
    ...(typeof dto['sharedBy'] === 'string' && { sharedBy: dto['sharedBy'] }),
  };
}

/**
 * Lê `{ items }` da lista de TVs, descartando o que não tem o mínimo; `null` quando o corpo não tem a forma esperada. Each
 * record of `joined` goes to the TV it became; one that became a TV out of the list says nothing.
 */
export function parseTvs(value: unknown): TvSummary[] | null {
  const items = (value as { items?: unknown } | null)?.items;
  if (!Array.isArray(items)) return null;
  const joined = parseJoined((value as { joined?: unknown }).joined);
  return items.map(parseTv).flatMap((tv) => {
    if (!tv) return [];
    const from = joined.flatMap(({ id, tvId }) => (tvId === tv.id ? [id] : []));
    return [from.length > 0 ? { ...tv, joinedFrom: from } : tv];
  });
}

function parseJoined(value: unknown): readonly { readonly id: string; readonly tvId: string }[] {
  if (!Array.isArray(value)) return [];
  return (value as (Record<string, unknown> | null)[]).flatMap((item) =>
    typeof item?.['id'] === 'string' && typeof item['tvId'] === 'string'
      ? [{ id: item['id'], tvId: item['tvId'] }]
      : [],
  );
}

/** Evento do vigia como chega pelo SSE; o formato é o mesmo do corpo da mensagem do agente. */
export type TvWatchdog = Pick<TvWatchdogV1Body, 'kind' | 'severity' | 'detail' | 'attempts' | 'at'>;

/** Nomes dos eventos do fluxo `/api/v1/tv/events`. */
export const TV_STREAM_EVENTS = {
  state: 'tv.state',
  shortcuts: 'tv.shortcuts',
  watchdog: 'tv.watchdog',
} as const;

function toVolume(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const number = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(number) ? number : null;
}

function toAdbPermission(value: unknown, agentOnline: boolean): AdbPermission | null {
  // Sem agente conectado não há o que dizer; um valor que esta versão não conhece é "não se sabe", nunca "falta".
  if (!agentOnline) return null;
  return value === 'granted' || value === 'missing' || value === 'pending' ? value : null;
}

function toAdbReason(value: unknown, agentOnline: boolean): string | null {
  return agentOnline && typeof value === 'string' && /^[a-z_]{1,32}$/.test(value) ? value : null;
}

function toWakeHints(value: unknown, agentOnline: boolean): readonly TvWakeHint[] {
  if (!agentOnline || !Array.isArray(value)) return [];
  // Um aviso que esta versão não conhece fica de fora: nunca vira texto na tela.
  const known = value.filter(
    (item): item is TvWakeHint => item === 'screenless_off' || item === 'replug',
  );
  return [...new Set(known)];
}

function toPower(value: unknown): TvPower {
  return value === 'on' || value === 'off' ? value : 'unknown';
}

function toConnection(value: unknown, agentOnline: boolean): TvConnection {
  // Sem agente conectado não há sessão com a TV, qualquer que seja a última leitura.
  if (!agentOnline) return 'disconnected';
  // Um valor que esta versão não conhece (uma API mais nova) é "reconectando", nunca "agente desligado".
  return value === 'hot' ||
    value === 'hibernating' ||
    value === 'disconnected' ||
    value === 'not_paired' ||
    value === 'waking'
    ? value
    : 'unknown';
}

/** Só vale o que a API manda: sem o campo não há elo, e nada aqui o deduz de `connection` ou de `power`. */
function toLink(value: unknown): TvLinkState | null {
  if (!value || typeof value !== 'object') return null;
  const dto = value as { version?: unknown; state?: unknown };
  if (Number(dto.version) !== LINK_VERSION) return 'unknown';
  return LINK_STATES.find((state) => state === dto.state) ?? 'unknown';
}

/** Lê o estado vindo da API ou do SSE; `null` quando o corpo não tem a forma esperada. */
export function parseState(value: unknown): TvState | null {
  if (!value || typeof value !== 'object') return null;
  const dto = value as Partial<TvStateDto>;
  const agentOnline = dto.agentOnline === true;
  const wakeHints = toWakeHints((dto as { wakeHints?: unknown }).wakeHints, agentOnline);
  const link = toLink(dto.link);
  return {
    power: toPower(dto.power),
    volume: agentOnline ? toVolume(dto.volume) : null,
    app: typeof dto.app === 'string' ? dto.app : null,
    connection: toConnection(dto.connection, agentOnline),
    agentOnline,
    updatedAt: typeof dto.updatedAt === 'string' ? dto.updatedAt : null,
    offlineSince: !agentOnline && typeof dto.offlineSince === 'string' ? dto.offlineSince : null,
    adbPermission: toAdbPermission(dto.adbPermission, agentOnline),
    adbPermissionReason: toAdbReason(dto.adbPermissionReason, agentOnline),
    ...(wakeHints.length > 0 ? { wakeHints } : {}),
    ...(link ? { link } : {}),
  };
}

/**
 * Põe um atalho na forma que a tela espera: `iconDataUri` sempre sai como texto ou `null` (linhas guardadas antes dos
 * ícones não têm o campo) e `installed` sempre sai booleano. Sem o campo (atalho de antes de a API separar "no
 * controle" de "instalado", vindo do cache ou de um servidor mais velho), vale `enabled`: o que estava ativo estava
 * instalado, e o resto não tem como ser aberto às cegas.
 */
export function normalizeShortcut(item: TvShortcut): TvShortcut {
  const icon = typeof item.iconDataUri === 'string' ? item.iconDataUri : null;
  const installed = typeof item.installed === 'boolean' ? item.installed : item.enabled === true;
  return item.iconDataUri === icon && item.installed === installed
    ? item
    : { ...item, iconDataUri: icon, installed };
}

/** Lê a lista de atalhos, descartando o que não tem o mínimo; a ordem é a de `position`. */
export function parseShortcuts(value: unknown): TvShortcut[] | null {
  if (!Array.isArray(value)) return null;
  const list = value.filter(
    (item): item is TvShortcut =>
      !!item &&
      typeof item === 'object' &&
      typeof (item as TvShortcut).id === 'string' &&
      typeof (item as TvShortcut).position === 'number',
  );
  return list.map(normalizeShortcut).sort((a, b) => a.position - b.position);
}

export function parseWatchdog(value: unknown): TvWatchdog | null {
  if (!value || typeof value !== 'object') return null;
  const entry = value as Partial<TvWatchdog>;
  if (typeof entry.kind !== 'string' || typeof entry.at !== 'string') return null;
  return {
    kind: entry.kind,
    severity: entry.severity ?? 'info',
    detail: typeof entry.detail === 'string' ? entry.detail : '',
    attempts: typeof entry.attempts === 'number' ? entry.attempts : 0,
    at: entry.at,
  };
}

/**
 * Nome mostrado de um atalho: o nome próprio do dono, depois o nome que o agente publica para o app (`tvLabel`) e só
 * então "Atalho n", com a posição que a API deu (a ordem do dono: quando ele muda a ordem, as posições são renumeradas e esse
 * nome acompanha).
 */
export function shortcutLabel(
  shortcut: Pick<TvShortcut, 'customLabel' | 'tvLabel' | 'position'>,
): string {
  const own = shortcut.customLabel?.trim();
  if (own) return own;
  const published = shortcut.tvLabel?.trim();
  if (published) return published;
  const position = shortcut.position;
  return $localize`:@@tv.shortcut.default-label:Atalho ${position}:position:`;
}

/** Hora local `HH:MM` de um instante ISO; vazio se o texto não for uma data. */
/** "28/10 19:24" no horário local; vazio se o valor não é uma data. */
export function dayClockText(value: string | number | Date | null): string {
  if (value === null) return '';
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
    .format(date)
    .replace(',', '');
}

export function clockText(value: string | number | Date | null): string {
  if (value === null) return '';
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('pt-BR', { hour: '2-digit', minute: '2-digit' }).format(date);
}
