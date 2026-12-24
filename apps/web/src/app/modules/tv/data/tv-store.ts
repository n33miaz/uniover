import { DOCUMENT } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import { DestroyRef, Injectable, computed, effect, inject, signal, untracked } from '@angular/core';
import { Subscription } from 'rxjs';
import { ConnectivityService } from '../../../core/connectivity/connectivity.service';
import { ResumeGrace } from '../../../core/connectivity/resume-grace';
import { SlowCommandWatch } from '../../../core/connectivity/slow-command';
import { SessionState } from '../../../core/session/session-state';
import { StreamEvent, StreamService } from '../../../core/sse/stream.service';
import { ClientTelemetry } from '../../../core/telemetry/client-telemetry';
import { TvPermissionService } from '../../../core/tv-permission/tv-permission.service';
import { FailureHelpService } from '../../../shared/ui/help-sheet/failure-help.service';
import { TvAccess } from './tv-access';
import { TvApi, phoneState, tvEventsPath } from './tv-api';
import { TvDirect } from './tv-direct';
import { TvPresence } from './tv-presence';
import type { TvCleanupReport, TvPowerSchedule } from './tv-api';
import { TV_CONFIG } from './tv-config';
import { TvAdbPermission } from './tv-adb-permission';
import {
  TvFailure,
  TvFailureContext,
  TvFailureKind,
  adbNoPromptMessage,
  describeFailure,
  forbiddenMessage,
  isExpiredInput,
  isPermissionNeeded,
} from './tv-errors';
import { ReadWatch } from './tv-read-watch';
import { withOrder } from './tv-order';
import { controllableTv } from './tv-hidden';
import { powerOffNotice } from './tv-power';
import { TvSelection } from './tv-selection';
import { PhoneTvs, isPhoneTv } from './transport/phone-tvs';
import { TvTransport } from './transport/tv-transport';
import {
  TV_STREAM_EVENTS,
  TvKey,
  TvLinkState,
  TvSettingsScreen,
  TvShortcut,
  TvState,
  TvSummary,
  TvWatchdog,
  clockText,
  dayClockText,
  parseShortcuts,
  parseState,
  parseWatchdog,
  tvCanPowerOffSafely,
} from './tv-types';

/**
 * Chip de estado do cabeçalho. `hibernating` é "controle dormindo": a TV não está desligada, só a sessão dorme. `loading`
 * é "ainda não sei" (sem leitura, reconectando, servidor acordando): a tela o mostra verde, como o controle pronto.
 * `unresponsive` é a leitura que passou do prazo sem resposta; `pc-off` é o computador do agente CONFIRMADO desligado
 * (fora da graça de presença da API, com o "desde quando" conhecido); `agent-off`, o agente fora sem esse detalhe.
 * `permission-needed` é o PC no ar e a TV achada, sem o "Permitir" de ninguém na tela dela.
 * `tv-waking` é a TV ligando: o agente abre a sessão e ela ainda não respondeu (não é erro: o comando espera).
 */
export type TvStatus =
  | 'unconfigured'
  | 'not-paired'
  | 'offline'
  | 'loading'
  | 'unresponsive'
  | 'pc-off'
  | 'agent-off'
  | 'tv-unreachable'
  | 'permission-needed'
  | 'hot'
  | 'hibernating'
  | 'tv-waking';

export type TvLink = 'ok' | 'waking' | 'offline';
export type TvStreamStatus = 'connecting' | 'live' | 'reconnecting';

/** As falhas em que repetir o mesmo pedido pode dar certo (o resto precisa de outra ação antes). */
const RETRYABLE_FAILURES: ReadonlySet<TvFailureKind> = new Set<TvFailureKind>([
  'network',
  'timeout',
  'agent-reconnecting',
  'command-failed',
  'unknown',
]);

/** As falhas que a falta do "Permitir" na tela da TV explica: a TV recebeu o pedido do PC e não o atendeu. */
const PERMISSION_FAILURES: ReadonlySet<TvFailureKind> = new Set<TvFailureKind>([
  'command-failed',
  'timeout',
]);

export interface TvNotice {
  readonly kind: 'error' | 'info';
  readonly text: string;
}

/** Resultado mais recente recebido nesta tela; o relatório completo permanece na API para consultas posteriores. */
export interface TvLastCleanup {
  readonly at: Date;
  readonly freedMb: number | null;
  readonly result: 'completed' | 'skipped';
  readonly reason: string | null;
}

/** Limite do texto digitado, o mesmo da API (caracteres Unicode, não unidades UTF-16). */
export const TV_TEXT_MAX = 200;

/**
 * O último estado visto da TV. Cada conta guarda o seu (`tvStateCacheKey`): a chave sem conta, de antes, não dizia de quem
 * era o estado, e a TV padrão é a mesma para todas as contas, então a conta seguinte a receberia. Hoje ela só se descarta.
 */
/** Teclas descartadas por chegarem velhas ao PC: tantas, dentro desta janela, viram um aviso. */
const EXPIRED_KEYS_TO_WARN = 3;
const EXPIRED_KEYS_WINDOW_MS = 5000;
// O vigia do agente tem 4 min para religar o controle; o aviso dura um pouco mais que isso.
const REPAIR_NOTE_MAX_MS = 5 * 60_000;
/**
 * A leitura de rotina dos apps (ao abrir o modal) pede à TV no máximo uma vez neste intervalo, por TV; "Atualizar lista"
 * pede sempre.
 */
export const QUIET_SHORTCUTS_REFRESH_MS = 5 * 60_000;
/** O código com que o agente recusa uma tecla que a TV (ou o aparelho ligado a ela) não tem. */
const UNSUPPORTED_KEY_CODE = 'unsupported';
const VOLUME_KEYS: ReadonlySet<TvKey> = new Set<TvKey>(['VOLUME_UP', 'VOLUME_DOWN', 'MUTE']);
const CHANNEL_KEYS: ReadonlySet<TvKey> = new Set<TvKey>(['CHANNEL_UP', 'CHANNEL_DOWN']);

/** A tecla voltou recusada porque a TV não a tem (um Roku sem volume pelo HDMI, por exemplo)?
 * Só o código exato `unsupported`: os `*_unsupported` (tecla de digitação, assinatura do APK)
 * recusam outra operação. */
function isUnsupportedKey(error: unknown): boolean {
  if (!(error instanceof HttpErrorResponse) || !error.error || typeof error.error !== 'object')
    return false;
  return (error.error as { agentError?: unknown }).agentError === UNSUPPORTED_KEY_CODE;
}

/** O aviso curto da tecla que a TV não tem: diz o que fazer, nunca o código. */
export function unsupportedKeyMessage(key: TvKey): string {
  if (VOLUME_KEYS.has(key)) {
    return $localize`:@@tv.key.unsupported.volume:Este aparelho não muda o volume da TV. Use o controle da TV.`;
  }
  if (CHANNEL_KEYS.has(key)) {
    return $localize`:@@tv.key.unsupported.channel:Esta TV não troca de canal pelo app.`;
  }
  return $localize`:@@tv.key.unsupported:Esta TV não tem essa tecla.`;
}
const CACHE_KEY = 'uniover.tv.last-state';
/**
 * Os ícones dos apps ficam numa chave só deles (também por conta, `tvIconsCacheKey`; a de antes só se descarta): cada um
 * pode ter ~44 mil caracteres e o estado é regravado a cada mudança de volume, então dentro do estado eles pesariam a cada
 * toque (e uma lista cheia estouraria a cota do navegador, levando junto o "visto às"). Aqui a gravação só acontece quando
 * a lista muda, e tem teto.
 */
const ICONS_KEY = 'uniover.tv.app-icons';
/** Teto, em caracteres de base64, do que se guarda de ícones: cerca de 1 MB, bem abaixo da cota de 5 MB do navegador. */
export const ICONS_CACHE_MAX_CHARS = 1_000_000;

/** Onde fica, por conta, o último estado visto da TV (o mesmo padrão das preferências e da escolha da TV). */
export function tvStateCacheKey(accountId: string): string {
  return `${CACHE_KEY}.${encodeURIComponent(accountId)}`;
}

/** Onde ficam, por conta, os ícones dos apps guardados à parte do estado. */
export function tvIconsCacheKey(accountId: string): string {
  return `${ICONS_KEY}.${encodeURIComponent(accountId)}`;
}

/**
 * A marca do texto de ícones que vale para a lista guardada no estado (tamanho e FNV-1a de 32 bits). As duas chaves são
 * gravadas à parte, e uma pode falhar sem a outra (cota cheia) ou ficar de uma lista mais velha (a lista chega antes do
 * estado): sem a marca, um atalho que passou a ser de outro app abriria sem rede com o logo do app de antes.
 */
export function tvIconsStamp(text: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index++) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return `${text.length}:${(hash >>> 0).toString(16)}`;
}

const STREAM_EVENTS = [
  TV_STREAM_EVENTS.state,
  TV_STREAM_EVENTS.shortcuts,
  TV_STREAM_EVENTS.watchdog,
  // O `StreamService` liga um ouvinte para cada nome pedido: "open" e "error" chegam como eventos e dão o
  // "reconectando" sem o core precisar expor o estado da conexão.
  'open',
  'error',
];

interface CachedTv {
  /** A TV de quem é o estado guardado (`null` = a padrão, também nos guardados de antes de haver várias). */
  readonly tv?: string | null;
  readonly state: TvState;
  readonly seenAt: number;
  readonly shortcuts: TvShortcut[] | null;
  /** A marca (`tvIconsStamp`) dos ícones desta lista; sem ela (ou outra), os ícones guardados não valem para ela. */
  readonly icons?: string | null;
}

/**
 * Texto digitado válido para a API: 0 a 200 caracteres, sem quebra de linha nem outros caracteres de controle. O vazio
 * é válido: significa "apague o que o agente digitou", e é como o campo da TV esvazia quando se apaga o texto.
 */
export function isValidTvText(text: string): boolean {
  if ([...text].length > TV_TEXT_MAX) return false;
  // eslint-disable-next-line no-control-regex
  return !/[\u0000-\u001f\u007f-\u009f]/.test(text);
}

/**
 * Estado da tela da TV (signals). Um só para as três abas; a tela chama `start` ao nascer (abre o fluxo SSE, busca o
 * estado e os atalhos e, enquanto a página está visível, "aquece" a sessão com a TV a cada poucos minutos) e `stop`
 * ao ser destruída. Nenhum botão do controle altera o estado de forma otimista: quem muda o estado é o que o servidor
 * informa. A única exceção é a ordem dos atalhos (`reorder`): ela só mexe numa lista da tela, não na TV, e volta ao que
 * era se o servidor recusar.
 *
 * Só faz o que a conta pode (`TvAccess`): sem `module:tv` não abre o fluxo nem busca nada, sem `tv:control` não aquece a
 * sessão e cada comando confere a própria permissão antes de ir ao servidor. Assim nenhuma chamada que a API recusaria
 * (403) sai daqui, e a tela, que já esconde o que a pessoa não pode, não depende só disso.
 *
 * Com várias TVs (`TvSelection`) o estado, os atalhos e o fluxo são os da TV escolhida. Trocar de TV (`selectTv`) apaga na
 * hora o que se sabia da anterior (a tela volta a "conectando" até a nova responder), reabre o fluxo na nova e descarta
 * qualquer resposta que ainda chegue da antiga: cada chamada assíncrona confere a `epoch` do instante em que saiu.
 *
 * O mesmo vale para a conta da sessão. O store é único para o app inteiro, então sair e entrar noutra conta sem recarregar
 * a página o deixaria com o estado, os atalhos, a lista de TVs e o último estado guardado da conta anterior. Quando a conta
 * (`SessionState.accountId`) muda, o store esquece tudo, fecha o fluxo e descarta o que ainda estiver em voo; a tela só volta a
 * pedir algo ao servidor depois de a lista de TVs da conta nova chegar. O que se guarda no aparelho (último estado e ícones)
 * é de uma conta só: sem rede, nunca se mostra o que outra conta deixou.
 */
@Injectable({ providedIn: 'root' })
export class TvStore {
  private readonly api = inject(TvApi);
  /** O canal direto do aparelho: a tela da TV o pede aberto, e ele só leva as teclas com a sessão da TV aberta. */
  private readonly direct = inject(TvDirect);
  /** As TVs que o app controla pelo próprio celular, sem o PC; vazio no navegador. */
  private readonly phones = inject(PhoneTvs);
  private readonly transport = inject(TvTransport);
  private readonly stream = inject(StreamService);
  private readonly connectivity = inject(ConnectivityService);
  /** O comando que fica sem resposta ganha o aviso "A TV não está respondendo" (ver `SlowCommandWatch`). */
  private readonly slow = inject(SlowCommandWatch);
  private readonly resumeGrace = inject(ResumeGrace);
  /** Cancela a escuta da volta ao app (só existe com a tela aberta). */
  private offResume: (() => void) | null = null;
  private readonly telemetry = inject(ClientTelemetry);
  private readonly config = inject(TV_CONFIG);
  private readonly doc = inject(DOCUMENT);
  private readonly access = inject(TvAccess);
  private readonly presenceSignal = inject(TvPresence);
  private readonly selection = inject(TvSelection);
  private readonly session = inject(SessionState);
  /** A falta de permissão do ADB abre a folha que a pede, em vez de só mostrar o erro. */
  private readonly adbPermission = inject(TvAdbPermission);
  /** As TVs da conta que ainda esperam o "Permitir" na tela delas. */
  private readonly permission = inject(TvPermissionService);
  /** Uma ação que falha abre a folha de ajuda (o que houve e o que fazer), no lugar do aviso passageiro de erro. */
  private readonly help = inject(FailureHelpService);

  private readonly _state = signal<TvState | null>(null);
  private readonly _seenAt = signal<number | null>(null);
  private readonly _shortcuts = signal<TvShortcut[] | null>(null);
  private readonly _watchdog = signal<TvWatchdog | null>(null);
  private readonly _notConfigured = signal(false);
  /** Um comando ou leitura CONFIRMOU o agente fora do ar antes de qualquer estado chegar (sem estado para marcar). */
  private readonly _agentUnavailable = signal(false);
  /** A primeira leitura do estado e a da lista de atalhos têm cada uma o seu esqueleto e o seu teto de espera. */
  private readonly stateWatch = new ReadWatch(
    () => this.config.skeletonDelayMs,
    () => this.config.readTimeoutMs,
    () => this.link() === 'waking',
  );
  private readonly shortcutsWatch = new ReadWatch(
    () => this.config.skeletonDelayMs,
    () => this.config.readTimeoutMs,
    () => this.link() === 'waking',
  );
  private readonly _streamStatus = signal<TvStreamStatus>('connecting');
  private readonly _notice = signal<TvNotice | null>(null);
  private readonly _inFlightKeys = signal(0);
  private readonly _sent = signal(0);
  private readonly _cleaning = signal(false);
  private readonly _lastCleanup = signal<TvLastCleanup | null>(null);
  private readonly _powerSchedule = signal<TvPowerSchedule | null>(null);
  private readonly _lastPowerSchedule = signal<TvPowerSchedule | null>(null);
  private readonly _powerScheduleLoaded = signal(false);
  /** O último texto gravado em `ICONS_KEY`, para não regravar o mesmo. */
  private iconsSaved = '';
  /** A marca dos ícones da lista em uso, que o estado guardado leva junto (ver `tvIconsStamp`). */
  private iconsStamp: string | null = null;
  /** A última lista que o servidor confirmou, guardada enquanto a ordem nova não é confirmada (volta para ela se for recusada). */
  private reorderBase: TvShortcut[] | null = null;
  /** A ordem mais nova pedida e ainda não enviada: toques em sequência viram um envio só, sempre com a última. */
  private reorderWanted: string[] | null = null;
  /** O envio em andamento; quem pede outra ordem durante ele se junta a ele. */
  private reorderRun: Promise<boolean> | null = null;
  /** A lista que chegou do servidor durante o envio, à espera: aplicada por cima, a tela piscaria de volta à ordem de um passo atrás. */
  private heldShortcuts: TvShortcut[] | null = null;

  /** Invalida os sinais públicos quando a referência de conta em memória muda. */
  private readonly accountEpoch = signal(0);
  /** Nada de uma conta anterior fica visível até a troca ser sincronizada, inclusive antes do próximo ciclo do Angular. */
  private readonly currentAccount = computed(() => {
    this.accountEpoch();
    return this.session.accountId() === this.account;
  });
  /** A TV em uso, se este celular a pareou. */
  private readonly phone = computed(() =>
    this.currentAccount() ? this.phones.find(this.selection.tvId()) : null,
  );
  /** O celular alcança a TV agora: os comandos vão por ele e o estado é o que ela conta a ele. */
  private readonly onPhone = computed(() => this.phone()?.status.reachable === true);
  /** Só este celular conhece a TV: não há PC nem servidor por trás dela. */
  private readonly onlyPhone = computed(() => isPhoneTv(this.selection.tvId()));
  readonly state = computed(() => {
    if (!this.currentAccount()) return null;
    return this.onPhone() ? phoneState(this.phone(), this._state()) : this._state();
  });
  readonly shortcuts = computed(() => (this.currentAccount() ? this._shortcuts() : null));
  readonly watchdog = computed(() => (this.currentAccount() ? this._watchdog() : null));
  readonly notConfigured = computed(() => this.currentAccount() && this._notConfigured());
  /** A primeira leitura do estado passou da espera curta: só o que depende dele mostra a forma de espera. */
  readonly stateLoading = computed(
    () => this.currentAccount() && this._state() === null && this.stateWatch.skeleton(),
  );
  /** A lista de apps passou da espera curta: só os atalhos e o painel de Apps mostram a forma de espera. */
  readonly shortcutsLoading = computed(
    () => this.currentAccount() && this._shortcuts() === null && this.shortcutsWatch.skeleton(),
  );
  /** A lista de apps não veio no prazo: o painel diz isso e oferece tentar de novo (nunca o brilho em laço). */
  readonly shortcutsFailed = computed(
    () => this.currentAccount() && this._shortcuts() === null && this.shortcutsWatch.timedOut(),
  );
  /** Algo ainda é esperado por mais que a espera curta (para o texto único do leitor de tela). */
  readonly loading = computed(() => this.stateLoading() || this.shortcutsLoading());
  readonly streamStatus = computed<TvStreamStatus>(() =>
    this.currentAccount() ? this._streamStatus() : 'connecting',
  );
  readonly notice = computed(() => (this.currentAccount() ? this._notice() : null));
  readonly inFlightKeys = computed(() => (this.currentAccount() ? this._inFlightKeys() : 0));
  /**
   * Quantos comandos o controle já despachou (tecla, atalho de app, limpeza, desligar), desde que a página nasceu. Só
   * cresce (a troca de conta não o zera): quem olha compara com o valor de quando começou, e o ponto de estado do
   * cabeçalho dá uma piscada curta a cada mudança. Conta o pedido saindo, não a resposta: a falha tem o aviso dela.
   */
  readonly sentCount = this._sent.asReadonly();
  /** Há uma limpeza da TV em andamento (leva alguns segundos): um pedido por vez, e o resto do controle segue. */
  readonly cleaning = computed(() => this.currentAccount() && this._cleaning());
  readonly lastCleanup = computed(() => (this.currentAccount() ? this._lastCleanup() : null));
  readonly powerSchedule = computed(() => (this.currentAccount() ? this._powerSchedule() : null));
  readonly lastPowerSchedule = computed(() =>
    this.currentAccount() ? this._lastPowerSchedule() : null,
  );

  readonly hibernateMinutes = this.config.hibernateMinutes;

  /** As TVs que a conta vê (`null` sem lista) e a que está em uso; o seletor do cabeçalho vive disto. */
  readonly tvs = this.selection.tvs;
  readonly selectedTv = this.selection.selected;
  /** O agente desta TV desliga com leitura: só aperta `POWER` com a TV lida como ligada e confirma o resultado. */
  readonly safePowerOff = computed(() => tvCanPowerOffSafely(this.selection.selected()));
  readonly canSchedulePowerOff = computed(
    () =>
      this._powerScheduleLoaded() &&
      this.access.power() &&
      this.safePowerOff() &&
      this.selection.selected()?.online === true &&
      this.link() === 'ok',
  );
  /** Há mais de uma TV: só então o título vira seletor. */
  readonly multiple = this.selection.multiple;

  /**
   * Com a TV em uso fora do alcance (o PC dela desligado ou sem a TV), a primeira outra TV que responde: quem trocou de
   * computador continua na TV do antigo, que segue sendo a padrão. É só uma oferta: a troca é da pessoa (`selectTv`).
   */
  readonly otherTv = computed<TvSummary | null>(() => {
    const status = this.status();
    if (status !== 'agent-off' && status !== 'pc-off' && status !== 'tv-unreachable') return null;
    const current = this.selection.selected()?.id;
    if (current === undefined) return null;
    return this.tvs()?.find((tv) => tv.id !== current && controllableTv(tv)) ?? null;
  });

  /** Hora (HH:MM) em que esta tela recebeu o último estado; é o "visto às" mostrado sem rede. */
  readonly seenAtText = computed(() => (this.currentAccount() ? clockText(this._seenAt()) : null));

  /**
   * O elo que a API publicou por último para a TV em uso; `null` quando não há o que afirmar (nada lido ainda, API que não
   * o manda ou aparelho sem rede, em que o último valor já não descreve o agora). A queda de conexão o apaga de vez: na
   * volta, só uma leitura pedida depois dela ou um evento novo do fluxo o traz.
   */
  readonly linkState = computed<TvLinkState | null>(() => {
    if (this.onPhone()) return 'ready';
    return this.currentAccount() && this.link() !== 'offline'
      ? (this._state()?.link ?? null)
      : null;
  });

  /** "PC Desligado desde 28/10 19:24" (horário local); `null` se o servidor não sabe desde quando. */
  readonly agentOffText = computed<string | null>(() => {
    const since = dayClockText(this._state()?.offlineSince ?? null);
    return since ? $localize`:@@tv.status.pc-off-since:PC Desligado desde ${since}:since:` : null;
  });

  readonly link = computed<TvLink>(() => {
    if (!this.connectivity.online() || this.connectivity.serverState() === 'offline')
      return 'offline';
    return this.connectivity.serverState() === 'waking' ? 'waking' : 'ok';
  });

  /** A TV em uso está entre as que a API diz que ainda precisam do "Permitir". */
  private readonly permissionMissing = computed(() => {
    const id = this.selection.selected()?.id;
    return id !== undefined && this.permission.pending().some((tv) => tv.tvId === id);
  });

  /** O que o último estado recebido diz (`null` se nunca chegou um); vale também sem rede, como "visto às". */
  readonly lastKnownStatus = computed<TvStatus | null>(() => {
    if (!this.currentAccount()) return null;
    const state = this._state();
    if (!state) return null;
    if (!state.agentOnline) return 'agent-off';
    // O agente está no ar e disse que não tem sessão com a TV: quem não alcança a TV é o PC (TV desligada, fora da rede
    // dele ou em outra rede). Não é "computador desligado".
    // Se a TV só espera o "Permitir" na tela dela, o que falta é isso, e não a rede.
    if (state.connection === 'disconnected') {
      return this.permissionMissing() ? 'permission-needed' : 'tv-unreachable';
    }
    if (state.connection === 'not_paired') return 'not-paired';
    if (state.connection === 'waking') return 'tv-waking';
    if (state.connection === 'unknown') return 'loading';
    return state.connection === 'hibernating' ? 'hibernating' : 'hot';
  });

  /**
   * O que a tela mostra. É otimista de propósito: o que ainda não é falha CONFIRMADA conta como pronto (`loading` e a
   * sessão acordando saem verdes). Só viram outra coisa a falta de rede, a falta de agente configurado, o agente que a
   * API deu como fora (`pc-off`, com o "desde quando"; `agent-off`, sem ele) e a primeira leitura que passou do prazo
   * (`unresponsive`). O servidor acordando não prova falha nenhuma: fica verde até a resposta.
   */
  readonly status = computed<TvStatus>(() => {
    if (this.onPhone()) return 'hot';
    if (this.link() === 'offline') return 'offline';
    const phone = this.phone();
    // Com o PC no ar é ele quem controla: o pareamento do celular só faz falta sem ele.
    if (phone?.status.needsPairing && !this._state()?.agentOnline) return 'not-paired';
    if (this.onlyPhone()) {
      if (phone) return phone.tried ? 'tv-unreachable' : 'loading';
      return this.phones.unread() ? 'unresponsive' : 'loading';
    }
    if (this.currentAccount() && this._notConfigured()) return 'unconfigured';
    if (this.link() === 'waking') return 'loading';
    if (this.pcOffConfirmed()) return 'pc-off';
    const known = this.lastKnownStatus();
    if (known === 'agent-off' || this._agentUnavailable()) return 'agent-off';
    if (known === null) {
      return this.currentAccount() && this.stateWatch.timedOut() ? 'unresponsive' : 'loading';
    }
    // Sessão dormindo é só o controle poupando a TV: o primeiro toque acorda. Pedido do dono: verde, como ligado.
    return known === 'hibernating' ? 'hot' : known;
  });

  /** O PC do agente está confirmado desligado: a API deu o agente como fora da graça e disse desde quando. */
  private readonly pcOffConfirmed = computed(() => {
    const state = this._state();
    return this.currentAccount() && state !== null && !state.agentOnline && !!state.offlineSince;
  });
  /** A tela é a do PC desligado: teclas cinza e tracejadas, que só tentam de novo, e a faixa no alto. */
  readonly pcOff = computed(() => this.status() === 'pc-off');

  /**
   * Dá para mandar comando: há rede, há agente configurado e ele não foi dado como desligado. O servidor acordando e a
   * primeira leitura em curso NÃO bloqueiam: o toque sai e espera (a API espera o agente até 25 s).
   */
  readonly canSend = computed(() => {
    if (!this.currentAccount() || this.account === null || this.listFirst()) return false;
    if (this.onPhone()) return true;
    if (this.link() === 'offline') return false;
    if (this.onlyPhone()) {
      // Um toque reabre a sessão, então a TV que não respondeu não apaga os botões.
      const status = this.phone()?.status;
      return status !== undefined && !status.needsPairing && !status.needsPermission;
    }
    return (
      !this._notConfigured() &&
      !this._agentUnavailable() &&
      this._state()?.connection !== 'not_paired' &&
      this._state()?.agentOnline !== false
    );
  });

  /** Os botões respondem ao toque: mandam o comando ou, com o PC desligado, pedem para tentar de novo. */
  readonly keysLive = computed(() => this.canSend() || this.pcOff());

  /**
   * Por que os botões estão desabilitados (sem falsa promessa); `null` quando estão ativos. A leitura sem resposta é a
   * exceção: os botões seguem ativos, mas a linha de aviso oferece tentar de novo.
   */
  readonly disabledReason = computed<string | null>(() => {
    if (this.canSend()) {
      switch (this.status()) {
        case 'unresponsive':
          return $localize`:@@tv.reason.unresponsive:O controle não recebeu resposta. Tente de novo.`;
        case 'tv-waking':
          return $localize`:@@tv.reason.waking:TV ligando… Os botões já funcionam e esperam a TV responder.`;
        case 'tv-unreachable':
          return $localize`:@@tv.reason.tv-unreachable:Não alcançamos a TV`;
        case 'permission-needed':
          return $localize`:@@tv.reason.permission-needed:Falta escolher Permitir na tela da TV.`;
        default:
          return null;
      }
    }
    if (this.link() === 'offline') {
      const seen = this.seenAtText();
      return seen
        ? $localize`:@@tv.reason.offline-seen:Sem rede: o controle precisa de internet. Estado visto às ${seen}:time:.`
        : $localize`:@@tv.reason.offline:Sem rede: o controle precisa de internet.`;
    }
    if (this.onlyPhone() && this.phone()?.status.needsPermission) {
      return $localize`:@@tv.reason.local-network:Permita que o uniover acesse os dispositivos da rede nas configurações do celular.`;
    }
    if (this.onlyPhone() && this.phones.unread()) {
      return $localize`:@@tv.reason.unresponsive:O controle não recebeu resposta. Tente de novo.`;
    }
    if (this.lastKnownStatus() === 'not-paired' || this.status() === 'not-paired') {
      return $localize`:@@tv.reason.not-paired:A TV não está pareada.`;
    }
    return this.currentAccount() && this._notConfigured()
      ? $localize`:@@tv.reason.not-configured:Nenhum computador foi configurado para controlar a TV.`
      : (this.agentOffText() ??
          $localize`:@@tv.reason.agent-off:O computador que controla a TV está desligado, então os botões não funcionam agora.`);
  });

  /** "controle religado às HH:MM" quando o vigia consertou o serviço; `null` sem evento recente. */
  readonly watchdogNote = computed<string | null>(() => {
    const entry = this.watchdog();
    if (!entry) return null;
    const time = clockText(entry.at);
    if (!time) return null;
    if (entry.kind === 'repaired' || entry.kind === 'recovered') {
      return $localize`:@@tv.watchdog.repaired:controle religado às ${time}:time:`;
    }
    if (entry.kind === 'repair_failed') {
      return $localize`:@@tv.watchdog.failed:reparo do controle falhou às ${time}:time:`;
    }
    if (entry.kind === 'repair_started') {
      return $localize`:@@tv.watchdog.repairing:Religando o controle da TV (pode levar alguns minutos)`;
    }
    return null;
  });

  private started = false;
  /** A conta de quem são o estado, a lista de TVs e o fluxo de agora (`null` = nenhuma): é a dona das chaves do aparelho. */
  private account: string | null = this.session.accountId();
  /** Já houve uma conta aqui: a seguinte espera a lista de TVs dela antes de pedir qualquer coisa. */
  private served = this.account !== null;
  /** Entrou outra conta e a lista de TVs dela ainda não chegou: nenhuma chamada automática sai antes disso. */
  private readonly listFirst = signal(false);
  /** A lista da conta nova está a caminho (um pedido só, mesmo que `connect` seja chamado de novo). */
  private listing = false;
  /**
   * Conta as trocas de TV. Toda chamada assíncrona guarda o valor de quando saiu e, ao voltar, só aplica o resultado se
   * ele continua o mesmo: uma resposta da TV anterior nunca cai na atual.
   */
  private epoch = 0;
  /** Número da leitura ou da mudança do agendamento que vale agora: uma leitura pedida antes dela já é antiga. */
  private scheduleStamp = 0;
  /** Quando a lista de apps foi pedida à TV pela última vez, por TV (limita a leitura de rotina ao abrir o modal). */
  private readonly shortcutsAskedAt = new Map<string, number>();
  /** Numera, na ordem em que acontecem, os pedidos ao servidor e os estados que chegam pelo fluxo. */
  private stateClock = 0;
  /** O número do que o estado atual reflete: resposta ou falha de um pedido anterior a ele não o altera mais. */
  private stateStamp = 0;
  /** O número da última queda de conexão: o elo de uma leitura pedida antes dela não vale mais. */
  private linkVoidedAt = 0;
  /** A TV de quem são o estado e o fluxo de agora (`null` = ainda não se sabe qual a API escolheu). */
  private resolvedId: string | null = null;
  /** O fluxo está aberto e o aquecimento armado: só acontece com a tela viva E com permissão de ver a TV. */
  private connected = false;
  /** Se já se tinha o controle quando o aquecimento rodou pela última vez: ganhar o controle depois aquece na hora. */
  private hadControl = false;
  private streamSub: Subscription | null = null;
  private wakeTimer: ReturnType<typeof setInterval> | undefined;
  private noticeTimer: ReturnType<typeof setTimeout> | undefined;
  /** Quando chegaram as teclas descartadas por idade da rajada de agora, e se a rajada já avisou. */
  private expiredKeys: number[] = [];
  private expiredWarned = false;
  private watchdogTimer: ReturnType<typeof setTimeout> | undefined;
  /** Ligado só enquanto o PC está no ar e a TV não: confere se o que falta é a permissão. */
  private permissionTimer: ReturnType<typeof setInterval> | undefined;

  /** Esconder a aba para o despertar; voltar é com a carência (abaixo), que junta os avisos da volta numa leitura só. */
  private readonly onVisibility = () => {
    if (!this.visible()) this.disarmWake();
  };
  /**
   * A volta ao app (aba de novo à vista ou página restaurada do cache, o caso do Safari do iPhone, que nem sempre dispara
   * `visibilitychange`): o fluxo e o estado podem estar velhos. Reconecta e relê na hora, uma vez por volta, mesmo quando o
   * navegador avisa a volta duas vezes.
   */
  private readonly onResume = () => {
    if (!this.visible()) return;
    this.connect();
    void this.wake(false);
    void this.refresh();
    this.armWake();
  };
  /** Um toque ou uma tecla na página: é a única coisa que prova alguém diante da tela (uma aba esquecida aberta não prova). */
  private readonly onTouch = () => {
    void this.presence();
  };
  private readonly onOnline = () => {
    this.connect();
    void this.refresh();
    void this.wake(false);
  };

  constructor() {
    inject(DestroyRef).onDestroy(() => this.stop());
    // A sessão pode trazer outra lista de permissões com a tela aberta: sem `module:tv` o fluxo fecha e as buscas
    // param; com ele (de volta) reabre; ganhar `tv:control` aquece a sessão com a TV na hora, sem esperar a próxima rodada.
    effect(() => {
      const view = this.access.view();
      const control = this.access.control();
      // A conta também move o efeito: com a tela aberta, outra aba pode ter trocado de conta e esta página renovado a sessão com ela.
      this.session.accountId();
      untracked(() => {
        this.syncAccount();
        if (!this.started) return;
        if (!view) this.disconnect();
        else if (!this.connected) this.connect();
        else if (control && !this.hadControl) void this.wake(false);
        this.hadControl = view && control;
      });
    });
    // O canal direto só leva as teclas com a sessão da TV aberta (`hot`): dormindo ou acordando, o agente reabre a sessão antes de
    // responder, e a espera da nuvem para isso é maior que a do canal.
    effect(() => {
      const state = this.currentAccount() ? this._state() : null;
      const live = state?.connection === 'hot' && state.agentOnline !== false;
      untracked(() => this.direct.setLive(live));
    });
    // Uma TV pareada (ou esquecida) neste celular entra (ou sai) da lista na hora, sem esperar o servidor.
    effect(() => {
      const own = this.phones.deviceTvs();
      untracked(() => {
        const list = this.selection.tvs();
        const account = list?.filter((tv) => !isPhoneTv(tv.id));
        if (!list || !account || (own.length === 0 && account.length === list.length)) return;
        this.selection.setTvs([...account, ...own]);
        this.reconcile();
      });
    });
    // A folha "Permissão da TV" diz a causa de verdade: a de ajuda que já estava aberta sai, e nunca ficam duas.
    effect(() => {
      if (this.permission.current() !== null) untracked(() => this.help.close());
    });
    // Sem conexão o elo conhecido deixa de descrever o agora, e a volta dela, sozinha, não o confirma de novo.
    effect(() => {
      if (this.link() !== 'offline') return;
      untracked(() => {
        this.linkVoidedAt = this.ticket();
        this._state.update((state) => (state?.link ? { ...state, link: null } : state));
      });
    });
  }

  start(): void {
    if (this.started) return;
    this.syncAccount();
    this.started = true;
    this._streamStatus.set('connecting');
    this.discardLegacyCaches();
    this.resolvedId = this.selection.tvId();
    this.hydrate();
    this.direct.start();
    this.doc.addEventListener('visibilitychange', this.onVisibility);
    this.doc.defaultView?.addEventListener('online', this.onOnline);
    this.offResume = this.resumeGrace.subscribe((event) => {
      if (event === 'begin') this.onResume();
    });
    this.doc.addEventListener('pointerdown', this.onTouch, { capture: true, passive: true });
    this.doc.addEventListener('keydown', this.onTouch, { capture: true, passive: true });
    this.connect();
  }

  stop(): void {
    if (!this.started) return;
    this.started = false;
    this.direct.stop();
    this.disconnect();
    this.doc.removeEventListener('visibilitychange', this.onVisibility);
    this.doc.defaultView?.removeEventListener('online', this.onOnline);
    this.offResume?.();
    this.offResume = null;
    this.doc.removeEventListener('pointerdown', this.onTouch, { capture: true });
    this.doc.removeEventListener('keydown', this.onTouch, { capture: true });
    // O prazo que apagaria cada um para aqui, então os dois saem junto: senão voltariam na próxima abertura.
    this.clearNotice();
    this.clearWatchdog();
    // Ao sair, o erro de uma leitura sem resposta não fica para a próxima vez que a tela abrir.
    this.stateWatch.done();
    this.shortcutsWatch.done();
    // A folha de ajuda é da tela que falhou: sair do controle a leva junto (o "Tentar de Novo" dela agiria de fora).
    this.help.close();
  }

  /**
   * Abre o fluxo, busca o estado e os atalhos e começa a aquecer. Sem permissão de ver a TV, ou sem conta, não faz nada. Se
   * entrou outra conta, antes busca a lista de TVs dela (`openAfterList`).
   */
  private connect(): void {
    if (
      this.connected ||
      this.listing ||
      !this.started ||
      !this.access.view() ||
      this.account === null
    ) {
      return;
    }
    if (this.listFirst()) {
      void this.openAfterList();
      return;
    }
    this.open();
  }

  /**
   * Com a conta nova, a primeira coisa pedida é a lista de TVs dela: só com ela se sabe qual TV abrir. Se ela não vier, não
   * abre o fluxo nem manda comandos sem alvo conhecido; a próxima volta de rede tenta a lista de novo. Uma troca de conta no
   * meio da espera descarta o resultado: a conta seguinte faz o próprio pedido.
   */
  private async openAfterList(): Promise<void> {
    this.listing = true;
    const epoch = this.epoch;
    try {
      if (this.link() === 'offline') return;
      const list = await this.fetchTvs();
      if (!this.live(epoch)) return;
      if (!list) return;
      this.selection.setTvs(list);
    } finally {
      if (epoch === this.epoch) this.listing = false;
    }
    if (!this.started) return;
    this.listFirst.set(false);
    this.resolvedId = this.selection.tvId();
    this.open();
  }

  private open(): void {
    if (this.connected || !this.started || !this.access.view()) return;
    this.connected = true;
    this._streamStatus.set('connecting');
    this.openStream();
    this.hadControl = this.access.control();
    void this.refresh();
    void this.wake(false);
    this.armWake();
  }

  /** Abre o fluxo da TV em uso no lugar do que estiver aberto; o que já está na tela fica. */
  private openStream(): void {
    this.streamSub?.unsubscribe();
    // O servidor não tem fluxo para uma TV que só este celular conhece: quem conta o estado dela é o app.
    if (this.onlyPhone()) return;
    this.streamSub = this.stream
      .open(tvEventsPath(this.selection.tvId()), STREAM_EVENTS)
      .subscribe((event) => {
        this.onEvent(event);
      });
  }

  private disconnect(): void {
    this.connected = false;
    this.hadControl = false;
    this.streamSub?.unsubscribe();
    this.streamSub = null;
    this.disarmWake();
    this.stopPermissionWatch();
  }

  /**
   * O PC no ar e a TV sem conexão pode ser só a falta do "Permitir" na tela dela (o caso de logo depois de instalar). A
   * lista é lida na hora e de tempos em tempos, porque o PC pode avisar disso depois de avisar que está sem a TV. Quando
   * a TV conecta, uma última leitura tira a folha que ainda estiver aberta sem ninguém ter pedido nada.
   */
  private watchPermission(): void {
    const state = this._state();
    const missing = this.connected && !!state?.agentOnline && state.connection === 'disconnected';
    if (!missing) {
      const wasMissing = this.permissionTimer !== undefined;
      this.stopPermissionWatch();
      if (wasMissing && this.permission.pending().length > 0) void this.permission.refresh();
      return;
    }
    if (this.permissionTimer !== undefined) return;
    void this.permission.refresh();
    this.permissionTimer = setInterval(() => {
      if (this.visible() && this.link() === 'ok') void this.permission.refresh();
    }, this.config.permissionCheckMs);
  }

  private stopPermissionWatch(): void {
    clearInterval(this.permissionTimer);
    this.permissionTimer = undefined;
  }

  /** Abre a folha que faz a TV mostrar o pedido, também para quem a tinha adiado. */
  askPermission(): void {
    const tv = this.selection.selected();
    if (tv && this.access.control()) this.permission.reopen(tv.id);
  }

  /** Busca de novo o estado e os atalhos (abertura da tela, volta da rede, volta de aba oculta). */
  async refresh(): Promise<void> {
    const epoch = this.begin();
    if (
      this.link() === 'offline' ||
      !this.access.view() ||
      this.account === null ||
      this.listFirst()
    ) {
      return;
    }
    // Só a PRIMEIRA leitura de cada coisa tem esqueleto e teto de espera: com dado já conhecido não há o que esconder, e a
    // leitura seguinte só o renova.
    if (this._state() === null) this.stateWatch.begin();
    if (this._shortcuts() === null) this.shortcutsWatch.begin();
    // Cada resposta é aplicada assim que chega, protegida pela `epoch` (se a TV ou a conta mudou no meio, ela é
    // descartada): uma lista de TVs ou um relatório de limpeza lentos não seguram o estado nem os atalhos que já voltaram.
    // Se a lista de TVs mostrar que a TV pedida não é a certa, a troca esquece o que já tinha chegado e busca o da certa.
    const asked = this.ticket();
    const stateDone = this.api.state().then(
      (value) => {
        // O fluxo, ou uma leitura pedida depois desta, pode ter chegado antes: esta resposta já é antiga.
        if (this.live(epoch) && asked > this.stateStamp) this.applyState(value, asked);
      },
      (error: unknown) => {
        if (!this.live(epoch)) return;
        // Só a falha CONFIRMADA pelo servidor vira estado (agente fora, nenhum agente configurado); "reconectando", rede
        // e tempo esgotado seguem como "ainda não sei" e o teto da leitura decide.
        const failure = describeFailure(error);
        if (failure.kind === 'agent-offline' || failure.kind === 'not-configured') {
          this.absorb(failure, asked);
        }
      },
    );
    const shortcutsDone = this.api.shortcuts().then(
      (value) => {
        if (this.live(epoch)) this.receiveShortcuts(value);
      },
      () => undefined,
    );
    const tvsDone = this.fetchTvs().then((tvs) => {
      if (!this.live(epoch) || !tvs) return;
      this.selection.setTvs(tvs);
      this.reconcile();
    });
    // Só quem pode limpar a TV lê o relatório (a API recusa os outros com 403).
    const cleanupDone = (
      this.access.cleanup() ? this.api.latestCleanup() : Promise.resolve(null)
    ).then(
      (report) => {
        if (this.live(epoch)) this.applyCleanupReport(report);
      },
      () => undefined,
    );
    // O agendamento de desligar mora no botão de energia do cabeçalho (o indicador de agendado): lê-se com o resto.
    const scheduleDone = this.refreshPowerSchedule();
    await Promise.all([stateDone, shortcutsDone, tvsDone, cleanupDone, scheduleDone]);
  }

  /**
   * Escolhe a TV que o controle usa (a escolha fica neste aparelho, por conta). Apaga na hora o que se sabia da anterior
   * e busca o da nova; escolher a que já está em uso não faz nada.
   */
  selectTv(id: string): void {
    this.syncAccount();
    if (id === this.selection.selected()?.id) return;
    this.selection.select(id);
    this.reconcile();
  }

  /**
   * Pede ao agente que aqueça a sessão com a TV. Só com a tela visível, com rede e com permissão de controlar (a API
   * recusa o pedido de quem não tem `tv:control`); falha não vira aviso.
   *
   * No app, o celular tenta primeiro: se ele alcança a TV, o agente não é chamado, e os dois não disputam a sessão.
   * `power` é o pedido da pessoa ("Tentar de Novo"), que também pode ligar a TV; as chamadas da própria tela não ligam nada.
   */
  async wake(power = true): Promise<void> {
    const epoch = this.begin();
    if (!this.visible() || !this.access.control() || this.account === null || this.listFirst()) {
      return;
    }
    if (this.phones.present) {
      await this.phones.start();
      if (!this.live(epoch)) return;
      // Sem saber ainda qual é a TV não dá para saber quem a leva: a lista chama de novo ao chegar (`reconcile`).
      if (this.selection.tvId() === null && this.phones.any()) return;
      const reached = await this.phones.open(this.selection.tvId(), power);
      if (reached || !this.live(epoch)) return;
    }
    if (this.link() !== 'ok' || this.onlyPhone()) return;
    // Com o agente fora do ar não há o que aquecer (e cada pedido recusado ocuparia a trilha de comandos): a volta
    // dele chega pelo fluxo, e a leitura periódica do estado cobre o fluxo caído.
    if (this._state()?.agentOnline === false) return;
    const asked = this.ticket();
    try {
      await this.api.wake();
      if (this.live(epoch)) this._notConfigured.set(false);
    } catch (error) {
      if (this.live(epoch)) this.absorb(describeFailure(error), asked);
    }
  }

  /**
   * Avisa a API (e, por ela, o agente) que alguém acabou de **tocar** na tela da TV. É o único sinal que deixa o agente
   * abrir uma conexão ADB nova por conta própria, e por isso só sai depois de um toque ou tecla (ou antes de abrir um
   * app ou limpar a TV): nada o manda por tempo, então uma aba visível e esquecida num monitor ou num tablet fixo não
   * mantém janela nenhuma aberta. Só com a tela **visível** (não basta "não oculta"), com rede, com permissão de
   * controlar e com o agente de pé; no máximo um a cada `presenceMinIntervalMs`, e quem chama espera o envio que já está a
   * caminho (ver {@link TvPresence}). Falha não vira aviso.
   *
   * Com o celular levando a TV os toques não avisam ninguém; `forAgent` é a exceção de um pedido que só o agente atende.
   */
  async presence(forAgent = false): Promise<void> {
    if (
      this.onlyPhone() ||
      (this.onPhone() && !forAgent) ||
      !this.started ||
      !this.connected ||
      this.doc.visibilityState !== 'visible' ||
      this.link() !== 'ok' ||
      !this.access.control() ||
      this.account === null ||
      this.listFirst() ||
      this._state()?.agentOnline === false
    ) {
      return;
    }
    await this.presenceSignal.signal();
  }

  /** Manda uma tecla. Devolve `true` se a TV confirmou; em falha o aviso já foi mostrado e a repetição deve parar. */
  async sendKey(key: TvKey): Promise<boolean> {
    const epoch = this.begin();
    if (!this.canSend() || !this.access.control() || this.account === null || this.listFirst()) {
      return false;
    }
    this._inFlightKeys.update((count) => count + 1);
    this._sent.update((count) => count + 1);
    const done = this.slow.begin('tv');
    const asked = this.ticket();
    try {
      await this.api.sendKey(key);
      if (this.live(epoch) && this._notice()?.kind === 'error') this.clearNotice();
      return true;
    } catch (error) {
      if (this.live(epoch)) {
        if (isExpiredInput(error)) this.noteExpiredKey();
        else if (isUnsupportedKey(error)) this.refuseKey(key);
        else this.fail(error, asked, undefined, () => void this.sendKey(key));
      }
      return false;
    } finally {
      done();
      // A troca de TV já zerou o contador: só a tecla da TV de agora o desconta.
      if (this.live(epoch)) this._inFlightKeys.update((count) => count - 1);
    }
  }

  /**
   * Põe `text` no campo que estiver aberto na TV (o agente trata cada envio como "o campo passa a ser este texto";
   * vazio apaga tudo o que ele digitou). Sem aviso flutuante, nem de sucesso nem de falha: a aba Teclado manda a
   * cada mudança do campo e mostra o resultado dentro da própria tela. Devolve `null` se a TV confirmou, ou a falha
   * (que também atualiza o que se sabe do agente, como `agent-offline`).
   */
  async sendText(text: string): Promise<TvFailure | null> {
    const epoch = this.begin();
    if (!this.access.text()) return forbidden();
    if (!this.canSend() || this.account === null || this.listFirst()) {
      return {
        kind: 'agent-offline',
        message: this.disabledReason() ?? '',
        retryAfterSeconds: null,
        help: 'pc-off',
      };
    }
    if (!isValidTvText(text)) {
      return {
        kind: 'invalid',
        message: $localize`:@@tv.keyboard.invalid:Escreva até 200 caracteres, sem quebra de linha.`,
        retryAfterSeconds: null,
        help: 'unknown',
      };
    }
    const done = this.slow.begin('tv');
    const asked = this.ticket();
    try {
      await this.api.sendText(text);
      return null;
    } catch (error) {
      const failure = describeFailure(error);
      this.telemetry.record({ kind: 'command-failure', module: 'tv', code: failure.kind });
      if (this.live(epoch)) this.absorb(failure, asked);
      return failure;
    } finally {
      done();
    }
  }

  /**
   * Desliga a TV com um único pedido (sem passkey: decisão do dono). Devolve a falha, se houver, para a folha
   * mostrar dentro dela. Depois disso a tela não promete que a TV volta: o estado vem do servidor.
   *
   * Com agente que declara o desligamento com leitura o pedido é explícito ("desligar", nunca a tecla às cegas): o
   * agente só aperta `POWER` com a TV lida como ligada, e o aviso diz o que de fato aconteceu. Com agente antigo, ou sem
   * saber o que o agente faz, segue o pedido de antes.
   */
  async powerOff(): Promise<TvFailure | null> {
    const epoch = this.begin();
    if (!this.access.power()) return forbidden();
    if (!this.canSend() || this.account === null || this.listFirst()) {
      return {
        kind: 'agent-offline',
        message: this.disabledReason() ?? '',
        retryAfterSeconds: null,
        help: 'pc-off',
      };
    }
    const safe = this.safePowerOff();
    this._sent.update((count) => count + 1);
    // Desligar espera o agente confirmar: o aviso vem com o prazo longo, mas vem.
    const done = this.slow.begin('tv', 'long');
    const asked = this.ticket();
    try {
      const outcome = await this.api.powerOff(safe);
      if (this.live(epoch)) this.showNotice('info', powerOffNotice(outcome));
      return null;
    } catch (error) {
      const failure = describeFailure(error, safe ? 'power-off' : undefined);
      this.telemetry.record({ kind: 'command-failure', module: 'tv', code: failure.kind });
      if (this.live(epoch)) this.absorb(failure, asked);
      return failure;
    } finally {
      done();
    }
  }

  async refreshPowerSchedule(): Promise<void> {
    const epoch = this.begin();
    if (!this.access.power() || this.account === null || this.link() !== 'ok') return;
    const asked = this.ticket();
    try {
      const response = await this.api.powerSchedule();
      if (this.live(epoch) && asked > this.scheduleStamp) {
        this.scheduleStamp = asked;
        this._powerSchedule.set(response.active);
        this._lastPowerSchedule.set(response.last);
        this._powerScheduleLoaded.set(true);
      }
    } catch {
      // A folha ainda permite desligar agora; a próxima abertura tenta ler de novo.
    }
  }

  async savePowerSchedule(dueAtUtc: string, timeZone: string): Promise<TvFailure | null> {
    const epoch = this.begin();
    if (!this.access.power()) return forbidden();
    if (!this.canSchedulePowerOff() || this.account === null)
      return {
        kind: 'agent-offline',
        message: this.disabledReason() ?? '',
        retryAfterSeconds: null,
        help: 'pc-off',
      };
    const done = this.slow.begin('tv');
    try {
      const saved = await this.api.savePowerSchedule(
        dueAtUtc,
        timeZone,
        this._powerSchedule()?.version ?? null,
      );
      if (this.live(epoch)) this.changeSchedule(saved);
      return null;
    } catch (error) {
      return await this.scheduleFailure(error, epoch);
    } finally {
      done();
    }
  }

  async cancelPowerSchedule(): Promise<TvFailure | null> {
    const epoch = this.begin();
    if (!this.access.power()) return forbidden();
    const active = this._powerSchedule();
    if (!active) return null;
    const done = this.slow.begin('tv');
    try {
      await this.api.cancelPowerSchedule(active.version);
      if (this.live(epoch)) this.changeSchedule(null);
      return null;
    } catch (error) {
      return await this.scheduleFailure(error, epoch);
    } finally {
      done();
    }
  }

  /** O agendamento mudou no servidor: lê de novo antes de responder, para a próxima tentativa valer sobre o que está na tela. */
  private async scheduleFailure(error: unknown, epoch: number): Promise<TvFailure> {
    const failure = describeFailure(error);
    if (failure.kind === 'schedule-changed' && this.live(epoch)) await this.refreshPowerSchedule();
    return failure;
  }

  /** O servidor confirmou a mudança: nenhuma leitura pedida antes desta resposta a desfaz. */
  private changeSchedule(active: TvPowerSchedule | null): void {
    this.scheduleStamp = this.ticket();
    this._powerSchedule.set(active);
  }

  /**
   * Abre o app na TV. Vale para qualquer app instalado, esteja ele fixado no controle ou não: `enabled` só decide quem
   * aparece na fileira de atalhos. Um app que saiu da TV não tem o que abrir (a API também o recusa).
   */
  async launch(shortcut: TvShortcut): Promise<boolean> {
    const epoch = this.begin();
    if (
      !this.canSend() ||
      !shortcut.installed ||
      !this.access.launch() ||
      this.account === null ||
      this.listFirst()
    ) {
      return false;
    }
    // Abrir um app usa o ADB: o sinal de presença vai antes, para o agente poder reconectar se precisar.
    this._sent.update((count) => count + 1);
    // O prazo conta desde o toque, inclusive a espera do sinal de presença.
    const done = this.slow.begin('tv');
    let asked = 0;
    try {
      if (!this.transport.carriesByPhone('launch')) await this.presence(true);
      // A TV ou a conta mudou durante a espera: o pedido iria para a escolhida depois, então não sai.
      if (!this.live(epoch)) return false;
      // Numerado só agora: o que o fluxo trouxe durante a espera não torna velha a falha deste pedido.
      asked = this.ticket();
      // Só o celular precisa saber qual é o app: a API o acha pelo atalho.
      await (this.phone()
        ? this.api.launch(shortcut.id, shortcut.package)
        : this.api.launch(shortcut.id));
      // Sem o nome do app no aviso: ele já está na tela (o atalho que a pessoa tocou).
      if (this.live(epoch)) {
        this.showNotice('info', $localize`:@@tv.apps.launched:App aberto na TV.`);
      }
      return true;
    } catch (error) {
      if (this.live(epoch)) this.fail(error, asked, undefined, () => void this.launch(shortcut));
      return false;
    } finally {
      done();
    }
  }

  /**
   * Abre na TV a tela de rede ou as configurações, só quando a pessoa toca no botão (nunca por tempo nem por conta própria).
   * Usa o ADB, então o sinal de presença vai antes, como ao abrir um app. Devolve `true` se a TV abriu; o aviso (sucesso ou
   * erro) já foi mostrado.
   */
  async openSettings(screen: TvSettingsScreen): Promise<boolean> {
    const epoch = this.begin();
    if (!this.canSend() || !this.access.settings() || this.account === null || this.listFirst()) {
      return false;
    }
    const done = this.slow.begin('tv');
    let asked = 0;
    try {
      if (!this.transport.carriesByPhone('settings')) await this.presence(true);
      // A TV ou a conta mudou durante a espera: o pedido iria para a escolhida depois, então não sai.
      if (!this.live(epoch)) return false;
      // Numerado só agora: o que o fluxo trouxe durante a espera não torna velha a falha deste pedido.
      asked = this.ticket();
      await this.api.openSettings(screen);
      if (this.live(epoch)) {
        this.adbPermission.confirmed();
        this.showNotice(
          'info',
          screen === 'WIFI'
            ? $localize`:@@tv.settings.opened-wifi:Rede aberta na TV.`
            : $localize`:@@tv.settings.opened-settings:Configurações abertas na TV.`,
        );
      }
      return true;
    } catch (error) {
      if (this.live(epoch)) {
        this.fail(error, asked, undefined, () => void this.openSettings(screen));
      }
      return false;
    } finally {
      done();
    }
  }

  /**
   * Limpa a TV (alivia a memória e, com o interruptor da TV ligado, fecha apps em segundo plano), sem derrubar a conexão
   * do controle. Um pedido por vez (um segundo toque enquanto roda não faz nada). Devolve `true` se a TV fez; o aviso com
   * o que foi feito, ou o erro, já foi mostrado. Não trava o resto do controle: só `cleaning` muda enquanto espera.
   */
  async cleanup(): Promise<boolean> {
    const epoch = this.begin();
    if (
      !this.canSend() ||
      this._cleaning() ||
      !this.access.cleanup() ||
      this.account === null ||
      this.listFirst()
    ) {
      return false;
    }
    this._cleaning.set(true);
    this._sent.update((count) => count + 1);
    // A limpeza leva até ~25 s de propósito: o aviso vem com o prazo longo, contado desde o toque.
    const done = this.slow.begin('tv', 'long');
    let asked = 0;
    try {
      await this.presence(true);
      // A TV ou a conta mudou durante a espera: o pedido iria para a escolhida depois, então não sai.
      if (!this.live(epoch)) return false;
      // Numerado só agora: o que o fluxo trouxe durante a espera não torna velha a falha deste pedido.
      asked = this.ticket();
      const result = await this.api.cleanup();
      if (this.live(epoch)) {
        this.adbPermission.confirmed();
        this._lastCleanup.set({
          at: new Date(),
          freedMb: typeof result.freedMb === 'number' ? result.freedMb : null,
          result: 'completed',
          reason: null,
        });
        if ((result.failedSteps?.length ?? 0) > 0) {
          // Etapas que não deram certo: dizer "TV limpa." seria mais do que foi feito.
          this.openHelp({
            kind: 'unknown',
            detail: $localize`:@@tv.cleanup.some-failed:A limpeza terminou, mas algumas etapas não deram certo. Confira a TV.`,
            retry: this.guardRetry(() => void this.cleanup()),
          });
        } else {
          this.showNotice('info', $localize`:@@tv.cleanup.done:TV limpa.`);
        }
      }
      return true;
    } catch (error) {
      if (this.live(epoch)) this.fail(error, asked, 'cleanup', () => void this.cleanup());
      return false;
    } finally {
      done();
      // A limpeza da TV anterior já foi desligada na troca; a flag agora pode ser de uma limpeza da atual.
      if (this.live(epoch)) this._cleaning.set(false);
    }
  }

  /**
   * Pede à TV a lista de apps de novo. `quiet` é a leitura de rotina (ao abrir o modal de apps): sem aviso nenhum, nem
   * de sucesso nem de falha, sem o fluxo da permissão do ADB, sem pedir enquanto a permissão falta e no máximo uma vez
   * a cada `quietIntervalMs` por TV. Sem `quiet` é o "Atualizar lista" da pessoa, que pede sempre.
   */
  async refreshShortcuts(
    options: { quiet?: boolean; quietIntervalMs?: number } = {},
  ): Promise<boolean> {
    const epoch = this.begin();
    if (!this.canSend() || !this.access.launch() || this.account === null || this.listFirst()) {
      return false;
    }
    const quiet = options.quiet === true;
    const tvKey = this.selection.selected()?.id ?? '';
    const now = Date.now();
    if (quiet) {
      const last = this.shortcutsAskedAt.get(tvKey);
      const interval = options.quietIntervalMs ?? QUIET_SHORTCUTS_REFRESH_MS;
      if (this.adbPermission.needs() || (last !== undefined && now - last < interval)) return false;
    }
    this.shortcutsAskedAt.set(tvKey, now);
    const done = quiet ? undefined : this.slow.begin('tv');
    // O aceite na TV pode chegar pelo fluxo antes da resposta recusada: a prova já sai armada daqui.
    if (!quiet) this.adbPermission.arm();
    const asked = this.ticket();
    try {
      await this.api.refreshShortcuts();
      // A lista nova chega pelo fluxo; buscar de novo cobre o caso de o fluxo estar reconectando.
      const list = await this.api.shortcuts();
      if (!this.live(epoch)) return true;
      this.adbPermission.confirmed();
      this.receiveShortcuts(list);
      // `quiet`: a leitura feita ao abrir o modal de apps é de rotina, sem aviso de "atualizada".
      if (!options.quiet) {
        this.showNotice('info', $localize`:@@tv.apps.refreshed:Lista de apps atualizada.`);
      }
      return true;
    } catch (error) {
      if (!this.live(epoch) || quiet) {
        if (!quiet) this.adbPermission.disarm();
        return false;
      }
      // Atualizar lista é o pedido da pessoa que faz a TV mostrar o aviso: aceitar lá é o próximo passo.
      const unconfirmed = () => {
        // O aviso chega uns segundos depois do toque: a TV ou a conta podem ter mudado nesse meio-tempo.
        if (!this.live(epoch)) return;
        this.openHelp({
          kind: 'unknown',
          detail: adbNoPromptMessage(),
          retry: this.guardRetry(() => void this.refreshShortcuts()),
        });
      };
      if (
        describeFailure(error).kind !== 'adb-permission' ||
        !this.adbPermission.prompted(unconfirmed)
      ) {
        this.adbPermission.disarm();
        this.fail(error, asked, undefined, () => void this.refreshShortcuts());
      }
      return false;
    } finally {
      done?.();
    }
  }

  /** Dá um nome próprio ao atalho; texto vazio volta ao nome da TV (ou a "Atalho n"). Não mexe na TV, então vale sem agente. */
  async renameShortcut(id: string, label: string): Promise<boolean> {
    return this.updateShortcut(id, { customLabel: label });
  }

  async setShortcutEnabled(id: string, enabled: boolean): Promise<boolean> {
    return this.updateShortcut(id, { enabled });
  }

  /**
   * Muda a ordem dos atalhos (só com `tv:edit-shortcuts`: sem ela nada é feito, e a API também recusa). `ids` é a lista COMPLETA, na ordem desejada. A tela
   * muda na hora e o servidor confirma depois; se ele recusar, a lista volta à última ordem que ele confirmou e um aviso
   * diz que não foi salvo. Toques em sequência não disparam um pedido por toque: enquanto um envio está em curso o
   * seguinte espera, e só a ordem mais nova é enviada. Devolve `true` se o servidor aceitou. Não mexe na TV, então vale
   * sem agente.
   */
  async reorder(ids: readonly string[]): Promise<boolean> {
    this.begin();
    if (!this.access.editShortcuts()) return false;
    if (this.link() !== 'ok' || this.account === null || this.listFirst()) {
      this.blocked(() => void this.reorder(ids));
      return false;
    }
    const current = this._shortcuts();
    const next = current ? withOrder(current, ids) : null;
    if (!current || !next) return false;

    this.reorderBase ??= current;
    this.reorderWanted = [...ids];
    this.applyShortcuts(next);
    this.reorderRun ??= this.runReorder();
    return this.reorderRun;
  }

  clearNotice(): void {
    clearTimeout(this.noticeTimer);
    this._notice.set(null);
  }

  private async updateShortcut(
    id: string,
    change: { customLabel?: string; enabled?: boolean },
  ): Promise<boolean> {
    const epoch = this.begin();
    if (!this.access.editShortcuts()) return false;
    if (!this.canEditShortcuts()) {
      this.blocked(() => void this.updateShortcut(id, change));
      return false;
    }
    const done = this.slow.begin('tv');
    const asked = this.ticket();
    try {
      const updated = await this.api.updateShortcut(id, change);
      if (!this.live(epoch)) return true;
      this._shortcuts.update(
        (list) => list?.map((item) => (item.id === id ? updated : item)) ?? list,
      );
      return true;
    } catch (error) {
      if (this.live(epoch)) {
        // Renomear e esconder só falam com o servidor: o PC desligado não impede repetir.
        this.fail(
          error,
          asked,
          undefined,
          () => void this.updateShortcut(id, change),
          () => this.canEditShortcuts(),
        );
      }
      return false;
    } finally {
      done();
    }
  }

  /** Editar um atalho só precisa do servidor e da lista desta TV, não do PC nem da TV ligados. */
  private canEditShortcuts(): boolean {
    return this.link() === 'ok' && this.account !== null && !this.listFirst();
  }

  private async runReorder(): Promise<boolean> {
    const epoch = this.begin();
    const done = this.slow.begin('tv');
    let sent: readonly string[] = [];
    try {
      while (this.reorderWanted) {
        const ids = this.reorderWanted;
        sent = ids;
        this.reorderWanted = null;
        const confirmedNow = await this.api.reorderShortcuts(ids);
        // Trocou de TV no meio do envio: a ordem confirmada é a da outra, e o estado de ordem já foi zerado na troca.
        if (!this.live(epoch)) return false;
        this.reorderBase = confirmedNow;
      }
      // Tudo confirmado: vale a lista que o servidor devolveu (renumerada por ele). Nada se espera entre aqui e o fim,
      // então nenhum pedido novo entra no meio.
      const confirmed = this.reorderBase;
      const held = this.heldShortcuts;
      this.reorderBase = null;
      this.heldShortcuts = null;
      if (confirmed) this.applyShortcuts(confirmed);
      // O que chegou do servidor durante o envio só importa se não é o que acabou de ser confirmado (outra mudança, do
      // agente ou do próprio dono, se cruzou com o envio): nesse caso a lista certa se busca de novo.
      if (confirmed && held && !sameShortcuts(held, confirmed)) void this.resyncShortcuts();
      return true;
    } catch (error) {
      if (!this.live(epoch)) return false;
      const base = this.reorderBase;
      this.reorderBase = null;
      this.reorderWanted = null;
      this.heldShortcuts = null;
      if (base) this.applyShortcuts(base);
      this.reportReorderFailure(error, sent);
      void this.resyncShortcuts();
      return false;
    } finally {
      done();
      // Depois da troca `reorderRun` já é de outra rodada (ou de nenhuma): só a rodada da TV de agora o limpa.
      if (this.live(epoch)) this.reorderRun = null;
    }
  }

  /** Falha de rede, de sessão ou de limite diz a causa; qualquer outra diz só o que importa aqui: não foi salvo. */
  private reportReorderFailure(error: unknown, ids: readonly string[]): void {
    const failure = describeFailure(error);
    const known =
      failure.kind === 'network' || failure.kind === 'session' || failure.kind === 'rate-limited';
    this.openHelp({
      // "Escolha outra opção" é conselho para a TV; a ordem quem recusou foi o servidor.
      kind: failure.help === 'unavailable' ? 'unknown' : failure.help,
      detail: known
        ? failure.message
        : $localize`:@@tv.apps.reorder-failed:Não foi possível salvar a nova ordem. Ela voltou ao que era.`,
      retry:
        RETRYABLE_FAILURES.has(failure.kind) && this.canEditShortcuts()
          ? this.guardRetry(
              () => void this.reorder(ids),
              () => this.canEditShortcuts(),
            )
          : undefined,
    });
  }

  private async resyncShortcuts(): Promise<void> {
    const epoch = this.begin();
    if (this.link() !== 'ok' || this.account === null || this.listFirst()) return;
    try {
      const list = await this.api.shortcuts();
      if (this.live(epoch)) this.receiveShortcuts(list);
    } catch {
      // sem rede agora: o fluxo ou a próxima busca trazem a lista certa
    }
  }

  /** Lista de atalhos vinda do servidor (fluxo ou busca): durante o envio de uma ordem ela espera a vez. */
  private receiveShortcuts(list: TvShortcut[]): void {
    this.shortcutsWatch.done();
    if (this.reorderRun) {
      this.heldShortcuts = list;
      return;
    }
    this.applyShortcuts(list);
  }

  private clearWatchdog(): void {
    clearTimeout(this.watchdogTimer);
    this.watchdogTimer = undefined;
    this._watchdog.set(null);
  }

  private updateWatchdogTimer(entry: TvWatchdog): void {
    clearTimeout(this.watchdogTimer);
    this.watchdogTimer = undefined;
    if (entry.kind !== 'repair_started') return;
    this.watchdogTimer = setTimeout(() => {
      if (this._watchdog()?.kind === 'repair_started') this._watchdog.set(null);
      this.watchdogTimer = undefined;
    }, REPAIR_NOTE_MAX_MS);
  }

  private onEvent(event: StreamEvent): void {
    // Um evento do fluxo da conta anterior que ainda chegue depois da troca é dela, não da atual.
    if (this.syncAccount()) return;
    switch (event.type) {
      case 'open':
        this._streamStatus.set('live');
        return;
      case 'error':
        this._streamStatus.set('reconnecting');
        return;
      case TV_STREAM_EVENTS.state: {
        const state = parseState(parse(event.data));
        if (state) this.applyState(state, this.ticket());
        this._streamStatus.set('live');
        return;
      }
      case TV_STREAM_EVENTS.shortcuts: {
        const list = parseShortcuts(parse(event.data));
        if (list) this.receiveShortcuts(list);
        return;
      }
      case TV_STREAM_EVENTS.watchdog: {
        const entry = parseWatchdog(parse(event.data));
        if (entry) {
          this._watchdog.set(entry);
          this.updateWatchdogTimer(entry);
        }
        return;
      }
    }
  }

  private applyState(state: TvState, stamp: number): void {
    this.stateStamp = stamp;
    this.stateWatch.done();
    if (state.agentOnline) this._agentUnavailable.set(false);
    // O agente voltou: o que a TV oferece (as capacidades) só chega depois do `hello` dele, então a lista se renova.
    const previous = this._state();
    if (previous && !previous.agentOnline && state.agentOnline) void this.refreshTvs();
    // O resto de uma resposta pedida antes da queda ainda serve; o elo dela, não.
    this._state.set(stamp < this.linkVoidedAt && state.link ? { ...state, link: null } : state);
    this._seenAt.set(Date.now());
    if (state.agentOnline) this._notConfigured.set(false);
    this.watchPermission();
    this.persist();
  }

  private applyCleanupReport(report: TvCleanupReport | null): void {
    if (!report || (report.result !== 'completed' && report.result !== 'skipped')) return;
    const at = new Date(report.startedAt);
    if (Number.isNaN(at.getTime())) return;
    this._lastCleanup.set({
      at,
      freedMb: report.freedMb,
      result: report.result,
      reason: report.reason,
    });
  }

  private applyShortcuts(list: TvShortcut[]): void {
    const next = this.keepKnownIcons(list);
    this._shortcuts.set(next);
    // Os ícones antes: o estado leva a marca deles.
    this.persistIcons(next);
    this.persist();
  }

  /**
   * Uma lista que chega sem o ícone de um app que a TV já tinha mandado (TV ocupada, leitura parcial) não apaga o ícone
   * da tela: o atalho mostraria a inicial no lugar do logo do app instalado. Um ícone novo da TV sempre vale.
   */
  private keepKnownIcons(list: TvShortcut[]): TvShortcut[] {
    const current = this._shortcuts();
    if (!current) return list;
    const icons = new Map(
      current.filter((item) => item.iconDataUri).map((item) => [item.id, item] as const),
    );
    if (icons.size === 0) return list;
    return list.map((item) => {
      const known = icons.get(item.id);
      return item.iconDataUri || !known || known.package !== item.package
        ? item
        : { ...item, iconDataUri: known.iconDataUri };
    });
  }

  /**
   * A lista de TVs, ou `null` se ela não veio (rota ausente em servidor antigo, sem permissão, sem rede): é só "não sei". No
   * app ela termina com as TVs que só este celular conhece, que valem sozinhas quando uma delas é a em uso e a lista não veio.
   */
  private async fetchTvs(): Promise<TvSummary[] | null> {
    const account = this.account;
    if (this.phones.present) await this.phones.start();
    try {
      const list = await this.api.tvs();
      if (!list) return null;
      if (account === this.session.accountId()) this.phones.reconcile(list);
      // O celular não conseguiu ler as TVs dele: a que está em uso não sumiu, e outra não toma o lugar dela.
      if (this.phones.unread() && this.onlyPhone() && !this.listFirst()) return null;
      return [...list, ...this.phones.deviceTvs()];
    } catch {
      return this.selection.tvs() === null && this.onlyPhone() && this.phone()
        ? [...this.phones.deviceTvs()]
        : null;
    }
  }

  /** Renova a lista de TVs (os pontos de estado e o que cada uma oferece); o seletor chama ao abrir. */
  async refreshTvs(): Promise<void> {
    const epoch = this.begin();
    if (
      this.link() === 'offline' ||
      !this.access.view() ||
      this.account === null ||
      this.listFirst()
    ) {
      return;
    }
    const list = await this.fetchTvs();
    if (list && this.live(epoch)) {
      this.selection.setTvs(list);
      this.reconcile();
    }
  }

  /**
   * Põe o que o controle mostra de acordo com a escolha. Sem TV resolvida ainda (o fluxo abriu sem `tvId`), a API
   * escolheu a primeira da lista, que é a que a escolha também aponta: adota-se, e só o fluxo reabre, com o id dela (uma vez
   * por aparelho: na próxima visita a TV já está guardada). Já com TV resolvida, uma escolha diferente (a pessoa trocou, ou
   * a guardada sumiu) troca de TV.
   */
  private reconcile(): void {
    const target = this.selection.selected()?.id ?? null;
    if (target === null) return;
    if (this.resolvedId === null) {
      this.resolvedId = target;
      if (this.connected) this.openStream();
      if (this.connected && this.phones.any()) void this.wake(false);
      return;
    }
    if (target !== this.resolvedId) this.switchTo(target);
  }

  /** Esquece tudo o que era da TV anterior e passa a falar com a nova (fluxo reaberto, estado e atalhos buscados de novo). */
  private switchTo(target: string): void {
    this.resolvedId = target;
    this.forget();
    if (!this.connected) return;
    this.disconnect();
    this._streamStatus.set('connecting');
    this.connect();
  }

  /**
   * Esquece o que se sabia (estado, atalhos, avisos, ordem em andamento) e passa a descartar o que ainda estiver em voo: a
   * `epoch` muda, e cada chamada confere a do instante em que saiu. Serve tanto à troca de TV quanto à de conta.
   */
  private forget(): void {
    this.epoch++;
    this._state.set(null);
    this._seenAt.set(null);
    this._shortcuts.set(null);
    this.clearWatchdog();
    this._notConfigured.set(false);
    this._agentUnavailable.set(false);
    this.stateWatch.stop();
    this.stateWatch.timedOut.set(false);
    this.shortcutsWatch.stop();
    this.shortcutsWatch.timedOut.set(false);
    this._cleaning.set(false);
    this._lastCleanup.set(null);
    this._powerSchedule.set(null);
    this._lastPowerSchedule.set(null);
    this._powerScheduleLoaded.set(false);
    this._inFlightKeys.set(0);
    this.reorderBase = null;
    this.reorderWanted = null;
    this.reorderRun = null;
    this.heldShortcuts = null;
    this.clearNotice();
    // Uma falha da TV ou da conta anterior não fica aberta por cima da nova, nem repete o pedido nela.
    this.help.close();
  }

  /**
   * A conta da sessão ainda é a do que o store guarda? Se mudou (outra pessoa entrou na mesma página, ou outra aba trocou
   * de conta), esquece tudo da anterior na hora: fecha o fluxo, descarta o que estava em voo, zera a lista de TVs (feita no
   * `TvSelection`) e, com a tela aberta e uma conta nova, pede primeiro a lista de TVs dela. Devolve se mudou.
   *
   * É síncrono de propósito: toda resposta atrasada confere a conta antes de ser aplicada (`live`), então não depende de um
   * efeito já ter rodado. O que vai para o aparelho usa `account` (a dona do que está na memória), nunca a conta lida na hora.
   */
  private syncAccount(): boolean {
    const next = this.session.accountId();
    if (next === this.account) return false;
    if (this.account !== null) this.served = true;
    this.account = next;
    this.accountEpoch.update((value) => value + 1);
    this.forget();
    this.resolvedId = null;
    this.iconsSaved = '';
    this.iconsStamp = null;
    this.listing = false;
    // A primeira conta de uma página que nasce já identificada não espera: não havia nada de outra para esquecer.
    this.listFirst.set(next !== null && this.served);
    this.disconnect();
    this._streamStatus.set('connecting');
    this.discardLegacyCaches();
    if (this.started) {
      this.hydrate();
      this.connect();
    }
    return true;
  }

  private ticket(): number {
    return ++this.stateClock;
  }

  /** Começa uma chamada: confere a conta e devolve a `epoch` com que ela vai ser conferida na volta. */
  private begin(): number {
    this.syncAccount();
    return this.epoch;
  }

  /** O resultado que voltou ainda vale: nem a TV nem a conta mudaram desde que a chamada saiu. */
  private live(epoch: number): boolean {
    this.syncAccount();
    return epoch === this.epoch;
  }

  /** As chaves sem conta, de antes, não dizem de quem é o que guardam: ninguém as lê, e a primeira partida com conta as apaga. */
  private discardLegacyCaches(): void {
    if (this.account === null) return;
    try {
      const storage = this.doc.defaultView?.localStorage;
      storage?.removeItem(CACHE_KEY);
      storage?.removeItem(ICONS_KEY);
    } catch {
      // armazenamento bloqueado: não há o que apagar nem o que vazar
    }
  }

  /**
   * Fatos que uma falha revela sobre o agente (sem aviso): o estado verdadeiro continua vindo do servidor. `asked` é o número
   * do pedido que falhou: se um estado mais novo chegou depois dele, a falha já não diz nada sobre o agora.
   */
  private absorb(failure: TvFailure, asked: number): void {
    if (asked <= this.stateStamp) return;
    if (failure.kind !== 'not-configured' && failure.kind !== 'agent-offline') return;
    // Falha aceita é o que se sabe de mais novo, com ou sem estado lido: uma leitura pedida antes dela não a desfaz.
    this.stateStamp = asked;
    // Ela também responde à primeira leitura: sem isto o esqueleto ficaria à espera de uma resposta que será descartada.
    this.stateWatch.done();
    if (failure.kind === 'not-configured') this._notConfigured.set(true);
    if (failure.kind === 'agent-offline') {
      // O servidor disse "fora do ar" fora da graça de presença (dentro dela a falha é `agent-reconnecting`, que não entra
      // aqui): é certeza, mesmo sem estado lido ainda.
      this._agentUnavailable.set(true);
      const state = this._state();
      if (!state) return;
      this._state.set({
        ...state,
        agentOnline: false,
        connection: 'disconnected',
        volume: null,
        // O elo guardado deixa de valer, salvo se já dizia o mesmo; o novo só a API informa.
        ...(state.link && state.link !== 'pc_offline' ? { link: null } : {}),
      });
    }
  }

  /** A TV não tem a tecla: nada muda no que se sabe do agente, só o aviso do que fazer. */
  private refuseKey(key: TvKey): void {
    this.telemetry.record({ kind: 'command-failure', module: 'tv', code: 'unsupported' });
    this.showNotice('error', unsupportedKeyMessage(key));
  }

  /**
   * A ação falhou: a folha de ajuda abre com a causa e o que fazer, e `retry` (quando quem chamou sabe repetir a ação)
   * vira o botão "Tentar de Novo" dela. Nada de aviso passageiro de erro: o que a pessoa precisa é do conselho.
   */
  private fail(
    error: unknown,
    asked: number,
    context?: TvFailureContext,
    retry?: () => void,
    /** Se repetir pode sair agora. Por padrão é poder enviar à TV; ações só do servidor passam a própria condição. */
    canRetry: () => boolean = () => this.canSend(),
  ): TvFailure {
    const failure = describeFailure(error, context);
    this.absorb(failure, asked);
    this.telemetry.record({ kind: 'command-failure', module: 'tv', code: failure.kind });
    // Falta de permissão do ADB: a folha "Liberar na TV" abre (ou o aviso já está na TV) e o erro não se repete em cima;
    // se a pessoa disse "Agora não", a folha de ajuda explica o que fazer.
    const handled =
      (failure.kind === 'adb-permission' && this.adbPermission.denied()) ||
      (failure.kind === 'adb-device-changed' && this.adbPermission.deviceChanged()) ||
      this.permissionExplains(failure) ||
      this.permissionLearned(error, failure);
    if (!handled) {
      // O botão só aparece quando repetir o mesmo pedido pode dar certo: sem envio possível ou com a causa na conta
      // (sessão, permissão, atalho que não existe mais), ele não faria nada ou repetiria o que não pode funcionar.
      const offer = retry && RETRYABLE_FAILURES.has(failure.kind) && canRetry() ? retry : undefined;
      // Permissão do ADB recusada depois de "Agora não": a folha de ajuda ganha o botão "Tentar de Novo",
      // que chama o refreshShortcuts barulhento (não quiet). Não repete a ação recusada.
      const adbPermissionRetry =
        failure.kind === 'adb-permission' && this.access.launch() && canRetry()
          ? () => void this.refreshShortcuts()
          : undefined;
      // Mensagem da ajuda: quando há botão "Tentar de Novo", inclui a instrução do botão.
      let detail = failure.message;
      if (adbPermissionRetry) {
        detail = $localize`:@@tv.error.adb-unauthorized-retry:A TV ainda não liberou o app. Toque em Tentar de Novo e aceite na TV.`;
      }
      const retryFn = offer ?? adbPermissionRetry;
      this.openHelp({
        kind: failure.help,
        detail,
        retry: retryFn ? this.guardRetry(retryFn, canRetry) : undefined,
      });
    }
    return failure;
  }

  /**
   * Uma tecla que o PC recebeu tarde e descartou (`expired`): sozinha não vira aviso (a pessoa já seguiu adiante). Várias em
   * poucos segundos querem dizer que o PC atrasou: o aviso sai uma vez por rajada (volta a valer depois de um respiro).
   */
  private noteExpiredKey(): void {
    const now = Date.now();
    this.expiredKeys = this.expiredKeys.filter((at) => now - at <= EXPIRED_KEYS_WINDOW_MS);
    if (this.expiredKeys.length === 0) this.expiredWarned = false;
    this.expiredKeys.push(now);
    if (this.expiredKeys.length < EXPIRED_KEYS_TO_WARN || this.expiredWarned) return;
    this.expiredWarned = true;
    this.showNotice('error', $localize`:@@tv.error.keys-expired:Algumas teclas foram ignoradas.`);
  }

  private showNotice(kind: TvNotice['kind'], text: string): void {
    clearTimeout(this.noticeTimer);
    this._notice.set({ kind, text });
    this.noticeTimer = setTimeout(() => this._notice.set(null), this.config.noticeMs);
  }

  /** O motivo de uma ação que não sai: o dos botões apagados ou, com o servidor acordando (botões ativos), o dele. */
  private blockedText(): string {
    return (
      this.disabledReason() ??
      $localize`:@@tv.reason.app-starting:O UniOver está iniciando. Tente de novo em instantes.`
    );
  }

  /**
   * A TV ainda espera o "Permitir" na tela dela: a falha abre a folha que faz o pedido, e não a de ajuda. Quem não pode
   * pedir lê na folha de ajuda o que falta. Devolve `true` se a falha já foi explicada.
   */
  private permissionExplains(failure: TvFailure): boolean {
    if (!this.started || this.status() !== 'permission-needed') return false;
    if (!PERMISSION_FAILURES.has(failure.kind)) return false;
    if (this.access.control()) {
      // Com uma folha de permissão já aberta (a desta TV ou a de outra) ela fica como está.
      if (this.permission.current() === null) this.askPermission();
    } else {
      this.openHelp({ kind: 'unknown', detail: this.disabledReason() });
    }
    return true;
  }

  /**
   * O agente disse que a TV precisa do "Permitir" (`tv_permission_needed`) antes de a lista da API saber: a lista é lida na
   * hora e a folha "Permissão da TV" abre agora, sem esperar a próxima visita. Nada é pedido à TV por aqui: só o toque em
   * "Pedir Agora" faz isso. Quem só vê o controle, ou uma lista que não traz a TV, cai na folha de ajuda de sempre.
   */
  private permissionLearned(error: unknown, failure: TvFailure): boolean {
    if (!this.started || !isPermissionNeeded(error) || !this.access.control()) return false;
    const epoch = this.begin();
    void this.permission.refresh().then(() => {
      if (!this.live(epoch)) return;
      if (this.permission.pending().length > 0) this.askPermission();
      else this.openHelp({ kind: 'unknown', detail: failure.message });
    });
    return true;
  }

  /**
   * A folha de ajuda é da tela do controle: uma falha que chega depois de sair dela não abre nada por cima da próxima.
   * Também não abre por cima da folha "Permissão da TV", que já diz o que fazer.
   */
  private openHelp(request: Parameters<FailureHelpService['open']>[0]): void {
    if (!this.started || this.permission.current() !== null) return;
    this.help.open(request);
  }

  /** A ação não saiu porque a TV não está pronta: a folha de ajuda diz o motivo, com o mesmo "Tentar de Novo". */
  private blocked(retry?: () => void): void {
    this.openHelp({
      kind: this.link() === 'offline' ? 'network' : 'unknown',
      detail: this.blockedText(),
      retry: retry ? this.guardRetry(retry) : undefined,
    });
  }

  /** Repete só se a TV e a conta ainda são as do pedido que falhou e o controle segue aberto. */
  private guardRetry(
    retry: () => void,
    canRetry: () => boolean = () => this.canSend(),
  ): () => void {
    const epoch = this.begin();
    return () => {
      if (!this.started || !this.live(epoch)) return;
      // Sem rede ou com o PC fora depois que a folha abriu: a ação sairia calada, então a folha diz o motivo.
      if (!canRetry()) {
        this.blocked();
        return;
      }
      retry();
    };
  }

  private visible(): boolean {
    return this.doc.visibilityState !== 'hidden';
  }

  private armWake(): void {
    this.disarmWake();
    if (!this.started || !this.connected || !this.visible()) return;
    this.wakeTimer = setInterval(() => {
      void this.wake(false);
      // Rede de segurança: se o fluxo caiu sem aviso, o estado ainda se renova a cada rodada.
      void this.refresh();
    }, this.config.wakeIntervalMs);
  }

  private disarmWake(): void {
    clearInterval(this.wakeTimer);
    this.wakeTimer = undefined;
  }

  private hydrate(): void {
    // Só vale como "último estado visto" quando não há rede: com rede, o estado novo chega em instantes e um
    // estado antigo, mesmo por um segundo, contaria uma história velha.
    if (this._state() || this.link() !== 'offline' || this.account === null) return;
    try {
      const raw = this.doc.defaultView?.localStorage.getItem(tvStateCacheKey(this.account));
      if (!raw) return;
      const cached = JSON.parse(raw) as Partial<CachedTv>;
      // O último estado guardado é de uma TV só: o de outra nunca vale como o desta.
      if ((cached.tv ?? null) !== this.selection.scope()) return;
      const state = parseState(cached.state);
      if (!state || typeof cached.seenAt !== 'number') return;
      // O elo é do instante em que chegou: o guardado não volta a valer quando a rede voltar.
      this._state.set(state.link ? { ...state, link: null } : state);
      this._seenAt.set(cached.seenAt);
      this._shortcuts.set(this.withCachedIcons(parseShortcuts(cached.shortcuts), cached.icons));
    } catch {
      // armazenamento indisponível ou texto corrompido: começa sem estado conhecido
    }
  }

  private persist(): void {
    const state = this._state();
    const seenAt = this._seenAt();
    if (this.account === null || !state || seenAt === null) return;
    try {
      // Sem os ícones (ver `ICONS_KEY`): o estado cabe sempre, qualquer que seja o tamanho deles.
      const shortcuts = this._shortcuts()?.map((item) => ({ ...item, iconDataUri: null })) ?? null;
      const cached: CachedTv = {
        tv: this.selection.scope(),
        state,
        seenAt,
        shortcuts,
        icons: this.iconsStamp,
      };
      this.doc.defaultView?.localStorage.setItem(
        tvStateCacheKey(this.account),
        JSON.stringify(cached),
      );
    } catch {
      // sem armazenamento: o estado só vive nesta tela
    }
  }

  /** Guarda os ícones da lista (os primeiros que couberem no teto); não regrava se nada mudou. */
  private persistIcons(list: TvShortcut[]): void {
    if (this.account === null) return;
    const icons: Record<string, string> = {};
    let used = 0;
    for (const item of list) {
      const uri = item.iconDataUri;
      if (typeof uri !== 'string' || used + uri.length > ICONS_CACHE_MAX_CHARS) continue;
      icons[item.id] = uri;
      used += uri.length;
    }
    // Chaves em ordem fixa: mudar a ordem dos atalhos não deve regravar (até 1 MB) o que não mudou.
    const text = JSON.stringify(
      Object.fromEntries(Object.entries(icons).sort(([a], [b]) => (a < b ? -1 : 1))),
    );
    this.iconsStamp = tvIconsStamp(text);
    if (text === this.iconsSaved) return;
    try {
      this.doc.defaultView?.localStorage.setItem(tvIconsCacheKey(this.account), text);
      this.iconsSaved = text;
    } catch {
      // sem armazenamento ou sem espaço: sem ícones ao abrir sem rede (aparece a inicial; a marca não confere), o resto
      // segue igual
    }
  }

  /** Devolve à lista guardada os ícones guardados à parte (a tela offline mostra os mesmos azulejos). */
  private withCachedIcons(list: TvShortcut[] | null, stamp: unknown): TvShortcut[] | null {
    if (!list || this.account === null) return null;
    let icons: Record<string, unknown> = {};
    try {
      const raw = this.doc.defaultView?.localStorage.getItem(tvIconsCacheKey(this.account));
      // Ícones de outra lista (ou de antes da marca) não dizem de que app são: a tela abre com as iniciais.
      const parsed: unknown = raw && stamp === tvIconsStamp(raw) ? JSON.parse(raw) : null;
      // A lista da tela agora é a guardada: o estado regravado continua levando a marca dos ícones dela.
      if (parsed) this.iconsStamp = stamp as string;
      if (parsed && typeof parsed === 'object') icons = parsed as Record<string, unknown>;
    } catch {
      // texto corrompido: segue sem ícones
    }
    return list.map((item) => {
      const icon = icons[item.id];
      return item.iconDataUri || typeof icon !== 'string' ? item : { ...item, iconDataUri: icon };
    });
  }
}

/** A conta não tem a permissão do comando (a tela não o oferece; isto cobre a troca de permissões com a tela aberta). */
function forbidden(): TvFailure {
  return {
    kind: 'forbidden',
    message: forbiddenMessage(),
    retryAfterSeconds: null,
    help: 'forbidden',
  };
}

/** As duas listas dizem o mesmo, atalho por atalho e na mesma ordem. */
function sameShortcuts(a: readonly TvShortcut[], b: readonly TvShortcut[]): boolean {
  return (
    a.length === b.length &&
    a.every((item, index) => {
      const other = b[index];
      return (
        item.id === other.id &&
        item.position === other.position &&
        item.enabled === other.enabled &&
        item.installed === other.installed &&
        item.customLabel === other.customLabel &&
        item.tvLabel === other.tvLabel &&
        item.iconDataUri === other.iconDataUri
      );
    })
  );
}

function parse(data: string): unknown {
  try {
    return JSON.parse(data);
  } catch {
    return null;
  }
}
