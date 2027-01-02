import { DOCUMENT } from '@angular/common';
import { DestroyRef, Injectable, computed, effect, inject, signal, untracked } from '@angular/core';
import { Subscription } from 'rxjs';
import { ConnectivityService } from '../../../core/connectivity/connectivity.service';
import { ResumeGrace } from '../../../core/connectivity/resume-grace';
import { SlowCommandWatch } from '../../../core/connectivity/slow-command';
import { DropWatch, GrowingRetry, QUIET_DROP_MS } from '../../../core/status/quiet-drop';
import { SessionState } from '../../../core/session/session-state';
import { StreamEvent, StreamService } from '../../../core/sse/stream.service';
import { ClientTelemetry } from '../../../core/telemetry/client-telemetry';
import { TvPermissionService } from '../../../core/tv-permission/tv-permission.service';
import { FailureHelpService } from '../../../shared/ui/help-sheet/failure-help.service';
import { TvAccess } from './tv-access';
import { TvApi, tvEventsPath } from './tv-api';
import { TvDirect } from './tv-direct';
import { TvPresence } from './tv-presence';
import type { TvCleanupReport } from './tv-api';
import { TV_CONFIG } from './tv-config';
import { TvAdbPermission } from './tv-adb-permission';
import {
  TEXT_UNCONFIRMED_CODE,
  TvFailure,
  agentOutdatedMessage,
  describeFailure,
  isExpiredInput,
} from './tv-errors';
import { TvJoined } from './tv-joined';
import { ReadWatch } from './tv-read-watch';
import { controllableTv } from './tv-hidden';
import {
  powerOffNotice,
  parkedSilentText,
  powerOnAdvice,
  powerOnFailureCode,
  powerOnUncertainText,
  powerSilentText,
  poweredOnText,
} from './tv-power';
import { TvPowerDoubt } from './tv-power-doubt';
import { TvPowerExpectation } from './tv-power-expect';
import { wantsTurnOn } from './tv-status';
import type { PhoneTurnOn } from './transport/phone-tvs';
import { TvSelection } from './tv-selection';
import { TvStoreFailures } from './tv-store-failures';
import { TvStorePersistence } from './tv-store-persistence';
import { TvStoreNotices, isUnsupportedKey } from './tv-store-notices';
import { TvStorePhone } from './tv-store-phone';
import { TvStorePowerSchedule } from './tv-store-power-schedule';
import { TvStoreShortcuts } from './tv-store-shortcuts';
import { TvStoreStatus } from './tv-store-status';
import {
  STREAM_EVENTS,
  TvLastCleanup,
  TvLink,
  TvStreamStatus,
  forbidden,
  isValidTvText,
  parse,
} from './tv-store-values';
import { TvStoreWatchdog } from './tv-store-watchdog';
import { TvTransport } from './transport/tv-transport';
import {
  TV_STREAM_EVENTS,
  TvKey,
  TvLinkState,
  TvSettingsScreen,
  TvShortcut,
  TvState,
  TvSummary,
  clockText,
  parseShortcuts,
  parseState,
  parseWatchdog,
  tvCanPowerOffSafely,
} from './tv-types';

export {
  ICONS_CACHE_MAX_CHARS,
  tvIconsCacheKey,
  tvIconsStamp,
  tvStateCacheKey,
} from './tv-state-cache';
export { QUIET_SHORTCUTS_REFRESH_MS } from './tv-store-shortcuts';
export { type TvStatus, appOnlyText, awayText, tvOffText } from './tv-store-status';
export { type TvNotice, unsupportedKeyMessage } from './tv-store-notices';
export {
  TV_TEXT_MAX,
  isValidTvText,
  type TvLastCleanup,
  type TvLink,
  type TvStreamStatus,
} from './tv-store-values';

/**
 * Estado da tela da TV (signals). Um só para as três abas; a tela chama `start` ao nascer (abre o fluxo SSE, busca o
 * estado e os atalhos e, enquanto a página está visível, "aquece" a sessão com a TV a cada poucos minutos) e `stop`
 * ao ser destruída. Nenhum botão do controle altera o estado de forma otimista: quem muda o estado é o que o servidor
 * informa, e o que um toque de energia espera fica à parte (`expectedPower`). A única exceção é a ordem dos atalhos
 * (`reorder`): ela só mexe numa lista da tela, não na TV, e volta ao que era se o servidor recusar.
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
  private readonly _notConfigured = signal(false);
  /** Um comando ou leitura CONFIRMOU o agente fora do ar antes de qualquer estado chegar (sem estado para marcar). */
  private readonly _agentUnavailable = signal(false);
  /** A primeira leitura do estado e a da lista de atalhos têm cada uma o seu esqueleto e o seu teto de espera. */
  private readonly stateWatch = new ReadWatch(
    () => this.config.skeletonDelayMs,
    () => this.config.readTimeoutMs,
    () => this.link() === 'waking',
  );
  /** "TV ligando" tem o seu teto: um estado que se perde no caminho não a deixa assim para sempre. */
  private readonly wakingWatch = new ReadWatch(
    () => this.config.skeletonDelayMs,
    () => this.config.wakingTimeoutMs,
    () => this.link() === 'waking',
  );
  private readonly _streamStatus = signal<TvStreamStatus>('connecting');
  private readonly _inFlightKeys = signal(0);
  private readonly _sent = signal(0);
  private readonly _cleaning = signal(false);
  private readonly _lastCleanup = signal<TvLastCleanup | null>(null);
  /** O último estado visto e os ícones dos apps, guardados no aparelho para abrir a tela sem rede. */
  private readonly persistence = new TvStorePersistence({
    account: () => this.account,
    scope: () => this.selection.scope(),
    state: () => this._state(),
    setState: (state) => this._state.set(state),
    seenAt: () => this._seenAt(),
    setSeenAt: (seenAt) => this._seenAt.set(seenAt),
    shortcuts: () => this.shortcutList.known(),
    restoreShortcuts: (list) => this.shortcutList.restore(list),
    linkOffline: () => this.link() === 'offline',
    watchWaking: (waking) => this.watchWaking(waking),
    stateCleared: () => this._agentUnavailable.set(false),
  });

  /** Invalida os sinais públicos quando a referência de conta em memória muda. */
  private readonly accountEpoch = signal(0);
  /** Nada de uma conta anterior fica visível até a troca ser sincronizada, inclusive antes do próximo ciclo do Angular. */
  private readonly currentAccount = computed(() => {
    this.accountEpoch();
    return this.session.accountId() === this.account;
  });
  /** A sequência de textos que falham já está na telemetria: a `epoch` em que ela começou. */
  private textFailing: number | null = null;
  /** The short notices of the remote, including those about keys that did not work. */
  private readonly notices = new TvStoreNotices();
  /** As TVs que o app controla pelo próprio celular, sem o PC. */
  private readonly phone = new TvStorePhone(this.currentAccount, () => this.started);
  /** O agendamento que desliga a TV em uso, guardado no servidor. */
  private readonly schedule = new TvStorePowerSchedule({
    currentAccount: this.currentAccount,
    identified: () => this.account !== null,
    linked: () => this.link() === 'ok',
    safePowerOff: () => this.safePowerOff(),
    disabledReason: () => this.disabledReason(),
    forbidden,
    begin: () => this.begin(),
    live: (epoch) => this.live(epoch),
    ticket: () => this.ticket(),
  });
  /** What the agent last said about repairing the remote. */
  private readonly repair = new TvStoreWatchdog(this.currentAccount);
  /** The help and permission sheets of an action that failed or could not leave. */
  private readonly failures = new TvStoreFailures({
    started: () => this.started,
    status: () => this.status(),
    byPhone: () => this.byPhone(),
    canSend: () => this.canSend(),
    offline: () => this.link() === 'offline',
    disabledReason: () => this.disabledReason(),
    begin: () => this.begin(),
    live: (epoch) => this.live(epoch),
    absorb: (failure, asked) => this.absorb(failure, asked),
    askPermission: () => this.askPermission(),
    refreshShortcuts: () => void this.refreshShortcuts(),
    canEditShortcuts: () => this.canEditShortcuts(),
    reorder: (ids) => void this.reorder(ids),
  });
  /** The shortcuts of the TV in use: the list, opening an app, the refresh, the edits and the order. */
  private readonly shortcutList = new TvStoreShortcuts({
    currentAccount: this.currentAccount,
    waking: () => this.link() === 'waking',
    editable: () => this.canEditShortcuts(),
    begin: () => this.begin(),
    live: (epoch) => this.live(epoch),
    ticket: () => this.ticket(),
    save: (list) => this.saveShortcuts(list),
    blocked: (retry) => this.failures.blocked(retry),
    // Renaming and hiding only talk to the server: a PC that is off does not prevent a new try.
    failed: (error, asked, retry) =>
      void this.failures.fail(error, asked, undefined, retry, () => this.canEditShortcuts()),
    reorderFailed: (error, ids) => this.failures.reorderFailed(error, ids),
    failures: this.failures,
    canSend: () => this.canSend(),
    ready: () => this.account !== null && !this.listFirst(),
    byPhone: () => this.phone.tv() !== null,
    presence: () => this.presence(true),
    sent: () => this._sent.update((count) => count + 1),
    notify: (message) => this.notices.show('info', message),
    reachable: () => this.appsReachable(),
    pcTellsApps: () => this.pcTellsApps(),
    relist: () => this.relist(),
  });
  /** Status, whether a command can leave and why it cannot. */
  private readonly screen = new TvStoreStatus({
    currentAccount: this.currentAccount,
    identified: () => this.account !== null,
    listFirst: () => this.listFirst(),
    link: () => this.link(),
    state: () => this._state(),
    notConfigured: () => this._notConfigured(),
    agentUnavailable: () => this._agentUnavailable(),
    readTimedOut: () => this.stateWatch.timedOut(),
    wakingTimedOut: () => this.wakingWatch.timedOut(),
    seenAtText: () => this.seenAtText(),
    phone: this.phone,
  });
  /** What a power tap asked for and the TV did not show yet. */
  private readonly power = new TvPowerExpectation({
    currentAccount: this.currentAccount,
    status: () => this.status(),
    state: () => this.state(),
    phoneTurningOn: () => this.phone.turningOn(),
    reread: () => void this.rereadState(),
    unanswered: () =>
      this.parked() ? void this.lookAgain() : this.notices.show('error', powerSilentText()),
  });
  /** "Turning on" or "turning off", expected and not confirmed: `state` and `status` stay the true ones. */
  readonly expectedPower = this.power.current;
  /** A request to turn the TV on that nothing confirmed yet, although the TV answers. */
  private readonly doubt = new TvPowerDoubt({
    currentAccount: this.currentAccount,
    status: () => this.status(),
    state: () => this.state(),
    link: () => this.linkState(),
  });
  /** The TV answers, but it did not say that the person's "turn on" worked: no screen may show it as on. */
  readonly unconfirmed = this.doubt.current;
  readonly state = computed(() => (this.currentAccount() ? this.phone.state(this._state()) : null));
  readonly shortcuts = this.shortcutList.list;
  readonly watchdog = this.repair.entry;
  readonly notConfigured = computed(() => this.currentAccount() && this._notConfigured());
  /** A primeira leitura do estado passou da espera curta: só o que depende dele mostra a forma de espera. */
  readonly stateLoading = computed(
    () => this.currentAccount() && this._state() === null && this.stateWatch.skeleton(),
  );
  /** A lista de apps passou da espera curta: só os atalhos e o painel de Apps mostram a forma de espera. */
  readonly shortcutsLoading = this.shortcutList.loading;
  /** A lista de apps não veio no prazo: o painel diz isso e oferece tentar de novo (nunca o brilho em laço). */
  readonly shortcutsFailed = this.shortcutList.failed;
  /** Algo ainda é esperado por mais que a espera curta (para o texto único do leitor de tela). */
  readonly loading = computed(() => this.stateLoading() || this.shortcutsLoading());
  readonly streamStatus = computed<TvStreamStatus>(() =>
    this.currentAccount() ? this._streamStatus() : 'connecting',
  );
  readonly notice = computed(() => (this.currentAccount() ? this.notices.current() : null));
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
  readonly powerSchedule = this.schedule.active;
  readonly lastPowerSchedule = this.schedule.last;

  readonly hibernateMinutes = this.config.hibernateMinutes;

  /** As TVs que a conta vê (`null` sem lista) e a que está em uso; o seletor do cabeçalho vive disto. */
  readonly tvs = this.selection.tvs;
  readonly selectedTv = this.selection.selected;
  /** O agente desta TV desliga com leitura: só aperta `POWER` com a TV lida como ligada e confirma o resultado. */
  readonly safePowerOff = computed(() => tvCanPowerOffSafely(this.selection.selected()));
  readonly canSchedulePowerOff = this.schedule.available;
  /** Há mais de uma TV: só então o título vira seletor. */
  readonly multiple = this.selection.multiple;

  /**
   * Com a TV em uso fora do alcance (o PC dela desligado ou sem a TV), a primeira outra TV que responde: quem trocou de
   * computador continua na TV do antigo, que segue sendo a padrão. É só uma oferta: a troca é da pessoa (`selectTv`).
   */
  readonly otherTv = computed<TvSummary | null>(() => {
    const status = this.status();
    const away = status === 'tv-off' && !this.screen.offWithinReach();
    if (status !== 'agent-off' && status !== 'pc-off' && status !== 'tv-unreachable' && !away) {
      return null;
    }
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
    if (this.phone.carries()) return 'ready';
    return this.currentAccount() && this.link() !== 'offline'
      ? (this._state()?.link ?? null)
      : null;
  });

  readonly agentOffText = this.screen.agentOffText;
  readonly unanswered = this.screen.unanswered;

  readonly link = computed<TvLink>(() => {
    if (!this.connectivity.online() || this.connectivity.serverState() === 'offline')
      return 'offline';
    return this.connectivity.serverState() === 'waking' ? 'waking' : 'ok';
  });

  readonly lastKnownStatus = this.screen.lastKnownStatus;
  readonly status = this.screen.status;
  readonly pcOff = this.screen.pcOff;
  readonly canSend = this.screen.canSend;
  readonly keysLive = this.screen.keysLive;
  readonly tapRetries = this.screen.tapRetries;
  readonly offWithinReach = this.screen.offWithinReach;
  /** The phone controls the TV in use: no text may blame the PC. */
  readonly byPhone = this.phone.controls;
  /** The PC of the TV is on another one: it tells nothing about this one, but may still turn it on. */
  private readonly parked = computed(
    () => this.currentAccount() && this.selection.selected()?.away === true,
  );
  /** The PC of the TV is known to be there to take a request to turn it on. */
  private readonly pcTurnsOn = computed(() => {
    if (this.parked()) return this.link() === 'ok';
    const state = this.currentAccount() ? this._state() : null;
    return (
      !this.phone.only() &&
      this.link() === 'ok' &&
      !this._notConfigured() &&
      !this._agentUnavailable() &&
      state?.agentOnline === true &&
      state.connection !== 'not_paired'
    );
  });
  /** "Turn on" has a way out: the phone that controls the TV in use, or its PC. */
  readonly canTurnOn = computed(
    () =>
      (this.phone.controls() && this.phone.turnsOn() && !this.phone.needsPermission()) ||
      this.pcTurnsOn(),
  );
  readonly disabledReason = this.screen.disabledReason;
  /** The TV in use is off, in standby, silent or did not confirm that it turned on. Nobody reads one that is parked. */
  private readonly seemsOff = computed(
    () =>
      this.unconfirmed() ||
      wantsTurnOn(this.status(), this.linkState(), this.state()?.power) ||
      (this.parked() && (this.status() === 'app-only' || this.status() === 'app-unpaired')),
  );
  /** It seems off, and a request to turn it on has a way out. */
  readonly turnsOn = computed(() => this.seemsOff() && this.canTurnOn());

  /** "controle religado às HH:MM" quando o vigia consertou o serviço; `null` sem evento recente. */
  readonly watchdogNote = this.repair.note;

  private started = false;
  /** Counts the calls to `start`: a late `release` stops nothing that somebody took since. */
  private turn = 0;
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
  /** The TV in use had no PC when the page connected, so there is no stream of it. */
  private withoutStream = false;
  /** O pedido de ligar a TV em uso que ainda está aberto: outro toque e as chamadas da tela esperam por ele, sem pedir de novo. */
  private turningOn: Promise<void> | null = null;
  /** The TVs whose setting to be turned on by the network was already shown since the app opened. */
  private readonly settingShown = new Set<string>();
  private wakeTimer: ReturnType<typeof setInterval> | undefined;
  private readonly drop = new DropWatch();
  /** The state is asked again with growing pauses while a drop lasts, without waiting for the stream or the next round. */
  private readonly rereads = new GrowingRetry(() => void this.rereadState());
  /** The stream was cut: only after the quiet time the screen says that it is reconnecting. */
  private cutTimer: ReturnType<typeof setTimeout> | undefined;
  /** Ligado só enquanto o PC está no ar e a TV não: confere se o que falta é a permissão. */
  private permissionTimer: ReturnType<typeof setInterval> | undefined;

  /** Esconder a aba para o despertar; voltar é com a carência (abaixo), que junta os avisos da volta numa leitura só. */
  private readonly onVisibility = () => {
    if (this.visible()) return;
    this.disarmWake();
    this.shortcutList.rest();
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
    inject(TvJoined).relist = () => this.refreshTvs();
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
    this.phone.keepListed(() => this.reconcile());
    this.phone.keepEntering(() => void this.refreshTvs());
    // A folha "Permissão da TV" diz a causa de verdade: a de ajuda que já estava aberta sai, e nunca ficam duas.
    effect(() => {
      if (this.permission.current() !== null) untracked(() => this.help.close());
    });
    // Sem conexão o elo conhecido deixa de descrever o agora, e a volta dela, sozinha, não o confirma de novo.
    effect(() => {
      if (this.link() !== 'offline') {
        untracked(() => this.shortcutList.restart());
        return;
      }
      untracked(() => {
        this.linkVoidedAt = this.ticket();
        this._state.update((state) => (state?.link ? { ...state, link: null } : state));
      });
    });
  }

  start(): void {
    this.turn++;
    if (this.started) return;
    this.syncAccount();
    this.started = true;
    this._streamStatus.set('connecting');
    this.persistence.discardLegacy(this.account);
    this.resolvedId = this.selection.tvId();
    this.persistence.forgetOldState();
    this.persistence.hydrate();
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
    this.power.end();
    this.doc.removeEventListener('visibilitychange', this.onVisibility);
    this.doc.defaultView?.removeEventListener('online', this.onOnline);
    this.offResume?.();
    this.offResume = null;
    this.doc.removeEventListener('pointerdown', this.onTouch, { capture: true });
    this.doc.removeEventListener('keydown', this.onTouch, { capture: true });
    // O prazo que apagaria cada um para aqui, então os dois saem junto: senão voltariam na próxima abertura.
    this.clearNotice();
    this.repair.clear();
    // Ao sair, o erro de uma leitura sem resposta não fica para a próxima vez que a tela abrir.
    this.stateWatch.done();
    this.wakingWatch.done();
    this.shortcutList.settle();
    // A folha de ajuda é da tela que falhou: sair do controle a leva junto (o "Tentar de Novo" dela agiria de fora).
    this.help.close();
  }

  /**
   * The home leaves the TV. The remote that opens in the same navigation starts right after, and goes on with what is
   * already open instead of asking for everything again; without it the store stops.
   */
  release(): void {
    const turn = this.turn;
    queueMicrotask(() => {
      if (turn === this.turn) this.stop();
    });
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
      this.shortcutList.follow(this.openAfterList());
      return;
    }
    this.open();
  }

  /**
   * Com a conta nova, a primeira coisa pedida é a lista de TVs dela: só com ela se sabe qual TV abrir. Se ela não vier, não
   * abre o fluxo nem manda comandos sem alvo conhecido: passado o teto da leitura a tela diz isso, e o "Tentar de Novo" (ou a
   * próxima volta de rede) pede a lista de novo. Uma troca de conta no meio da espera descarta o resultado: a conta seguinte
   * faz o próprio pedido.
   */
  private async openAfterList(): Promise<void> {
    this.listing = true;
    this.stateWatch.begin();
    this.shortcutList.expect();
    const epoch = this.epoch;
    try {
      const known = await this.phone.knownTvs(this.link() === 'offline');
      if (!this.live(epoch) || (!known && this.link() === 'offline')) return;
      const list = known ?? (await this.fetchTvs());
      if (!this.live(epoch)) return;
      if (!list) return;
      this.selection.setTvs(list);
    } finally {
      if (epoch === this.epoch) this.listing = false;
    }
    if (!this.started) return;
    this.listFirst.set(false);
    // O estado tem o prazo inteiro dele: o de antes era da lista.
    this.stateWatch.extend();
    this.shortcutList.extendWait();
    this.resolvedId = this.selection.tvId();
    this.open();
  }

  private open(): void {
    if (this.connected || !this.started || !this.access.view()) return;
    this.connected = true;
    this._streamStatus.set('connecting');
    this.openStream();
    this.hadControl = this.access.control();
    void this.showKnown();
    void this.refresh();
    void this.wake(false);
    this.armWake();
  }

  /**
   * With a TV paired on this phone the page does not wait for the server: until it answers, the list and the shortcuts are
   * the last ones this device saw.
   */
  private async showKnown(): Promise<void> {
    const epoch = this.begin();
    const list = await this.phone.knownTvs(this.link() === 'offline');
    if (!list || !this.live(epoch) || !this.started) return;
    if (this.selection.tvs() === null) {
      this.selection.setTvs(list);
      this.reconcile();
    }
    if (this.account === null || !this.phone.tv() || this.shortcutList.known() !== null) return;
    const seen = this.persistence.loadShortcuts(this.account, this.selection.scope());
    if (seen) this.shortcutList.restore(seen);
  }

  /** Abre o fluxo da TV em uso no lugar do que estiver aberto; o que já está na tela fica. */
  private openStream(): void {
    this.streamSub?.unsubscribe();
    // O servidor não tem fluxo para uma TV que só este celular conhece: quem conta o estado dela é o app.
    this.withoutStream = this.phone.only();
    if (this.withoutStream) return;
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
    this.rereads.stop();
    this.forgetCut();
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
    if (this.listFirst() && this.stateWatch.timedOut()) {
      this.relist();
      return;
    }
    if (!this.access.view() || this.account === null || this.listFirst()) return;
    // Sem rede a lista também tem prazo: a tela diz que ela não veio, e a volta da rede a busca.
    this.shortcutList.expect();
    if (this.link() === 'offline') return;
    // Só a PRIMEIRA leitura de cada coisa tem esqueleto e teto de espera: com dado já conhecido não há o que esconder, e a
    // leitura seguinte só o renova.
    if (this._state() === null) this.stateWatch.begin();
    // Cada resposta é aplicada assim que chega, protegida pela `epoch` (se a TV ou a conta mudou no meio, ela é
    // descartada): uma lista de TVs ou um relatório de limpeza lentos não seguram o estado nem os atalhos que já voltaram.
    // Se a lista de TVs mostrar que a TV pedida não é a certa, a troca esquece o que já tinha chegado e busca o da certa.
    const stateDone = this.readState(epoch);
    const shortcutsDone = this.shortcutList.load();
    const tvsDone = this.fetchTvs().then((tvs) => {
      if (!this.live(epoch) || !tvs) return;
      this.selection.setTvs(tvs);
      this.reconcile();
      this.phone.listed();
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

  /** A lista da conta nova não veio: é ela que falta. Passado o prazo, pede-se outra mesmo com o pedido anterior ainda mudo. */
  private relist(): void {
    if (this.stateWatch.timedOut()) this.listing = false;
    this.connect();
  }

  /** Há uma tela à vista e uma TV de quem ler os apps. Uma TV só do celular conta os dela quando o aceita. */
  private appsReachable(): boolean {
    return (
      this.started &&
      this.visible() &&
      this.access.view() &&
      this.account !== null &&
      this.link() !== 'offline' &&
      this.tvs()?.length !== 0 &&
      !this.phone.only()
    );
  }

  /** O PC está no ar com a TV ao alcance e sem permissão pendente: pedir os apps a ele não mostra nada na TV. */
  private pcTellsApps(): boolean {
    const state = this._state();
    return (
      state?.agentOnline === true &&
      (state.connection === 'hot' || state.connection === 'hibernating') &&
      state.adbPermission !== 'missing' &&
      state.adbPermission !== 'pending'
    );
  }

  private readState(epoch: number): Promise<void> {
    const asked = this.ticket();
    return this.api.state().then(
      (value) => {
        // O fluxo, ou uma leitura pedida depois desta, pode ter chegado antes: esta resposta já é antiga.
        if (!this.live(epoch) || asked <= this.stateStamp) return;
        this.drop.back();
        this.applyState(value, asked);
      },
      (error: unknown) => {
        if (!this.live(epoch)) return;
        // Só a falha CONFIRMADA pelo servidor vira estado (agente fora, nenhum agente configurado); "reconectando", rede
        // e tempo esgotado seguem como "ainda não sei" e o teto da leitura decide.
        const failure = describeFailure(error);
        if (failure.kind === 'agent-offline' || failure.kind === 'not-configured') {
          this.absorb(failure, asked);
        } else if (failure.kind === 'network' || failure.kind === 'timeout') {
          this.drop.trouble();
          this.planReread();
        }
      },
    );
  }

  private planReread(): void {
    if (this.started && this.connected) this.rereads.plan();
  }

  private async rereadState(): Promise<void> {
    if (!this.started || !this.connected || !this.visible() || this.phone.only()) return;
    await this.readState(this.begin());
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
   * Pede ao agente que aqueça a sessão com a TV ou, com `power`, que ligue a TV. Só com a tela visível, com rede e com
   * permissão de controlar (a API recusa o pedido de quem não tem `tv:control`); só a falha do pedido da pessoa vira aviso.
   *
   * No app, o celular tenta primeiro: se ele alcança a TV, o agente não é chamado, e os dois não disputam a sessão.
   * `power` é o pedido da pessoa ("Tentar de Novo"), que também pode ligar a TV; as chamadas da própria tela não ligam nada.
   */
  async wake(power = true): Promise<void> {
    const epoch = this.begin();
    if (!this.visible() || !this.access.control() || this.account === null || this.listFirst()) {
      return;
    }
    if (this.turningOn) return this.turningOn;
    if (!power) return this.reach(epoch, false);
    if (this.power.waiting) return;
    if (this.turnsOn()) this.power.begin('on');
    // The app and the agent read the power before they press the button, so asking again is no blind toggle.
    if (this.seemsOff()) this.doubt.begin();
    const request = this.reach(epoch, true).finally(() => {
      if (this.turningOn === request) this.turningOn = null;
    });
    this.turningOn = request;
    return request;
  }

  private async reach(epoch: number, power: boolean): Promise<void> {
    if (power && this.wakingWatch.timedOut()) this.wakingWatch.begin();
    let byPhone: PhoneTurnOn | null = null;
    const tell = () => {
      if (power) this.power.end('on');
      this.tellTurnOn(byPhone);
    };
    if (this.phone.present) {
      const { handled, turnOn } = await this.phone.open(power, () => this.live(epoch));
      // Um pedido de ligar que começou no meio desta espera já cuida da TV.
      if (!this.live(epoch) || (!power && this.turningOn)) return;
      byPhone = turnOn;
      const code = byPhone && powerOnFailureCode(byPhone);
      if (code) this.telemetry.record({ kind: 'command-failure', module: 'tv', code });
      // A parked TV only gets a wake packet from its PC, never the power key: asking after the phone cannot turn it off.
      const pcToo = power && this.parked() && turnOn?.result === 'unreachable' && this.visible();
      if (handled && !pcToo) return tell();
    }
    if (this.link() !== 'ok') return tell();
    if (power && this.parked()) return this.turnOn(epoch, byPhone);
    if (this.phone.only()) return tell();
    // Com o agente fora do ar não há o que aquecer (e cada pedido recusado ocuparia a trilha de comandos): a volta
    // dele chega pelo fluxo, e a leitura periódica do estado cobre o fluxo caído.
    if (this._state()?.agentOnline === false) return tell();
    if (power) return this.turnOn(epoch, byPhone);
    const asked = this.ticket();
    try {
      await this.api.wake();
      if (this.live(epoch)) this._notConfigured.set(false);
    } catch (error) {
      if (this.live(epoch)) this.absorb(describeFailure(error), asked);
    }
  }

  /** How the request the phone carried ended, for the person who made it. */
  private tellTurnOn(byPhone: PhoneTurnOn | null): void {
    if (!byPhone) return;
    if (byPhone.result === 'on') {
      this.doubt.end();
      this.notices.show('info', poweredOnText());
    }
    const tvId = this.selection.tvId() ?? '';
    const advice = powerOnAdvice(byPhone, this.settingShown.has(tvId));
    if (!advice) return;
    if (byPhone.result === 'unreachable') this.settingShown.add(tvId);
    this.failures.open({ kind: 'unknown', detail: advice });
  }

  /** `byPhone`: the phone tried first and did not reach the TV. */
  private async turnOn(epoch: number, byPhone: PhoneTurnOn | null): Promise<void> {
    // Ligar espera a TV confirmar, como desligar: o aviso de demora vem com o prazo longo.
    const done = this.slow.begin('tv', 'long');
    const asked = this.ticket();
    // The phone may have used up the time of the tap: the computer gets its own.
    if (this.turnsOn()) this.power.begin('on');
    try {
      const outcome = await this.api.powerOn();
      if (!this.live(epoch)) return;
      this._notConfigured.set(false);
      if (this.parked() && (outcome === 'on' || outcome === 'already_on')) this.parkedOn();
      else if (outcome === 'on' || outcome === 'already_on') {
        this.power.confirm('on');
        this.doubt.end();
        void this.readState(epoch);
      } else if (outcome !== 'waking') this.power.end('on');
      if (outcome === 'uncertain') this.notices.show('error', powerOnUncertainText());
      // No result: the PC is older than the request. With the TV on the phone, what the person reads is about the TV.
      if (outcome === null) {
        if (byPhone && this.phone.paired()) this.tellTurnOn(byPhone);
        else this.notices.show('error', agentOutdatedMessage());
      }
    } catch (error) {
      if (!this.live(epoch)) return;
      this.power.end('on');
      if (byPhone && this.phone.paired()) {
        // The phone controls this TV: what the person reads is about the TV, not about the PC that could not help.
        this.absorb(describeFailure(error), asked);
        this.tellTurnOn(byPhone);
      } else {
        const parked = this.parked();
        this.failures.fail(
          error,
          asked,
          parked ? 'power-on-parked' : undefined,
          () => void this.wake(),
          () => (parked ? this.canTurnOn() : this.canSend()),
        );
      }
    } finally {
      done();
    }
  }

  /** A parked TV is on: no state of it will come to say so. */
  private parkedOn(): void {
    this.power.end('on');
    this.doubt.end();
    this.notices.show('info', poweredOnText());
  }

  /**
   * The time of a parked TV to turn on ended, and it sends no state. Its PC reads a Samsung before it sends anything, so asking
   * once more tells whether it is on; the others say nothing to it.
   */
  private async lookAgain(): Promise<void> {
    const epoch = this.epoch;
    let kind = this.selection.selected()?.kind;
    if (kind === 'samsung' && this.link() === 'ok') {
      this.power.begin('on');
      this.power.confirm('on');
      const outcome = await this.api.powerOn().catch(() => null);
      if (!this.live(epoch)) return;
      if (outcome === 'on' || outcome === 'already_on') return this.parkedOn();
      this.power.end('on');
      // With no answer from the PC, nothing was read.
      if (outcome === null) kind = null;
    }
    this.failures.open({ kind: 'unknown', detail: parkedSilentText(kind) });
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
      this.phone.only() ||
      (this.phone.carries() && !forAgent) ||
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
    const inDoubt = this.doubt.request;
    try {
      await this.api.sendKey(key);
      if (this.live(epoch)) {
        this.doubt.end(inDoubt);
        if (this.notices.current()?.kind === 'error') this.clearNotice();
      }
      return true;
    } catch (error) {
      if (this.live(epoch)) {
        if (isExpiredInput(error)) this.notices.expiredKey();
        else if (isUnsupportedKey(error)) this.notices.refuseKey(key);
        else this.failures.fail(error, asked, undefined, () => void this.sendKey(key));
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
   * vazio apaga tudo o que ele digitou). Sem aviso nenhum, nem o de comando lento: a barra do Teclado manda a cada
   * mudança do campo e mostra o estado na borda dele. Devolve `null` se a TV confirmou, ou a falha (que também atualiza
   * o que se sabe do agente, como `agent-offline`); a telemetria conta uma falha por sequência, não uma por tentativa.
   */
  async sendText(text: string): Promise<TvFailure | null> {
    const epoch = this.begin();
    if (!this.access.text()) return forbidden();
    if (!this.canSend() || this.account === null || this.listFirst()) {
      return {
        kind: 'agent-offline',
        message: this.disabledReason() ?? '',
        retryAfterSeconds: null,
        help: this.byPhone() ? 'unknown' : 'pc-off',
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
    const asked = this.ticket();
    try {
      await this.api.sendText(text);
      this.textFailing = null;
      return null;
    } catch (error) {
      const failure = describeFailure(error);
      if (failure.code === TEXT_UNCONFIRMED_CODE) {
        this.textFailing = null;
        return failure;
      }
      if (this.textFailing !== epoch) {
        this.textFailing = epoch;
        this.telemetry.record({ kind: 'command-failure', module: 'tv', code: failure.kind });
      }
      if (this.live(epoch)) this.absorb(failure, asked);
      return failure;
    }
  }

  /**
   * Desliga a TV com um único pedido (sem passkey: decisão do dono). A falha, se houver, vira o aviso da
   * tela (a folha já fechou) e volta para quem chamou. Depois disso a tela não promete que a TV volta: o estado vem do servidor.
   *
   * Com agente que declara o desligamento com leitura o pedido é explícito ("desligar", nunca a tecla às cegas): o
   * agente só aperta `POWER` com a TV lida como ligada, e o aviso diz o que de fato aconteceu. Com agente antigo, ou sem
   * saber o que o agente faz, segue o pedido de antes.
   */
  async powerOff(): Promise<TvFailure | null> {
    const epoch = this.begin();
    const tell = (failure: TvFailure) => {
      if (failure.message) this.notices.show('error', failure.message);
      return failure;
    };
    if (!this.access.power()) return tell(forbidden());
    if (!this.canSend() || this.account === null || this.listFirst()) {
      return tell({
        kind: 'agent-offline',
        message: this.disabledReason() ?? '',
        retryAfterSeconds: null,
        help: this.byPhone() ? 'unknown' : 'pc-off',
      });
    }
    if (this.power.waiting) return null;
    this.power.begin('off');
    this.doubt.end();
    const safe = this.safePowerOff();
    this._sent.update((count) => count + 1);
    // Desligar espera o agente confirmar: o aviso vem com o prazo longo, mas vem.
    const done = this.slow.begin('tv', 'long');
    const asked = this.ticket();
    try {
      const outcome = await this.api.powerOff(safe);
      if (!this.live(epoch)) return null;
      this.notices.show('info', powerOffNotice(outcome));
      if (outcome !== 'sent') {
        this.power.confirm('off');
        void this.rereadState();
      }
      return null;
    } catch (error) {
      const failure = describeFailure(error, safe ? 'power-off' : undefined);
      this.telemetry.record({ kind: 'command-failure', module: 'tv', code: failure.kind });
      if (this.live(epoch)) {
        this.power.end('off');
        this.absorb(failure, asked);
        tell(failure);
      }
      return failure;
    } finally {
      done();
    }
  }

  refreshPowerSchedule(): Promise<void> {
    return this.schedule.refresh();
  }

  savePowerSchedule(dueAtUtc: string, timeZone: string): Promise<TvFailure | null> {
    return this.schedule.save(dueAtUtc, timeZone);
  }

  cancelPowerSchedule(): Promise<TvFailure | null> {
    return this.schedule.cancel();
  }

  /** Abre o app na TV; o aviso (sucesso ou erro) já foi mostrado. */
  launch(shortcut: TvShortcut): Promise<boolean> {
    return this.shortcutList.launch(shortcut);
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
        this.notices.show(
          'info',
          screen === 'WIFI'
            ? $localize`:@@tv.settings.opened-wifi:Rede aberta na TV.`
            : $localize`:@@tv.settings.opened-settings:Configurações abertas na TV.`,
        );
      }
      return true;
    } catch (error) {
      if (this.live(epoch)) {
        this.failures.fail(error, asked, undefined, () => void this.openSettings(screen));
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
          this.failures.open({
            kind: 'unknown',
            detail: $localize`:@@tv.cleanup.some-failed:A limpeza terminou, mas algumas etapas não deram certo. Confira a TV.`,
            retry: this.failures.guardRetry(() => void this.cleanup()),
          });
        } else {
          this.notices.show('info', $localize`:@@tv.cleanup.done:TV limpa.`);
        }
      }
      return true;
    } catch (error) {
      if (this.live(epoch)) this.failures.fail(error, asked, 'cleanup', () => void this.cleanup());
      return false;
    } finally {
      done();
      // A limpeza da TV anterior já foi desligada na troca; a flag agora pode ser de uma limpeza da atual.
      if (this.live(epoch)) this._cleaning.set(false);
    }
  }

  /** Pede à TV a lista de apps de novo; `quiet` é a leitura de rotina, sem aviso nenhum. */
  refreshShortcuts(options: { quiet?: boolean; quietIntervalMs?: number } = {}): Promise<boolean> {
    return this.shortcutList.refresh(options);
  }

  /** Dá um nome próprio ao atalho; texto vazio volta ao nome da TV (ou a "Atalho n"). Não mexe na TV, então vale sem agente. */
  async renameShortcut(id: string, label: string): Promise<boolean> {
    return this.shortcutList.update(id, { customLabel: label });
  }

  async setShortcutEnabled(id: string, enabled: boolean): Promise<boolean> {
    return this.shortcutList.update(id, { enabled });
  }

  /**
   * Muda a ordem dos atalhos (só com `tv:edit-shortcuts`: sem ela nada é feito, e a API também recusa). `ids` é a lista COMPLETA, na ordem desejada. A tela
   * muda na hora e o servidor confirma depois; se ele recusar, a lista volta à última ordem que ele confirmou e um aviso
   * diz que não foi salvo. Toques em sequência não disparam um pedido por toque: enquanto um envio está em curso o
   * seguinte espera, e só a ordem mais nova é enviada. Devolve `true` se o servidor aceitou. Não mexe na TV, então vale
   * sem agente.
   */
  reorder(ids: readonly string[]): Promise<boolean> {
    return this.shortcutList.reorder(ids);
  }

  /** The short notice, for something that ended after its own sheet closed. */
  tell(kind: 'error' | 'info', text: string): void {
    this.notices.show(kind, text);
  }

  clearNotice(): void {
    this.notices.clear();
  }

  /** Editar um atalho só precisa do servidor e da lista desta TV, não do PC nem da TV ligados. */
  private canEditShortcuts(): boolean {
    return this.link() === 'ok' && this.account !== null && !this.listFirst();
  }

  private onEvent(event: StreamEvent): void {
    // Um evento do fluxo da conta anterior que ainda chegue depois da troca é dela, não da atual.
    if (this.syncAccount()) return;
    switch (event.type) {
      case 'open':
        this.drop.back();
        this.streamLive();
        return;
      case 'error':
        this.drop.trouble();
        this.cutTimer ??= setTimeout(() => this._streamStatus.set('reconnecting'), QUIET_DROP_MS);
        return;
      case TV_STREAM_EVENTS.state: {
        const state = parseState(parse(event.data));
        if (state) this.applyState(state, this.ticket());
        this.streamLive();
        return;
      }
      case TV_STREAM_EVENTS.shortcuts: {
        const list = parseShortcuts(parse(event.data));
        if (list) this.shortcutList.receive(list);
        return;
      }
      case TV_STREAM_EVENTS.watchdog: {
        const entry = parseWatchdog(parse(event.data));
        if (entry) this.repair.receive(entry);
        return;
      }
    }
  }

  private streamLive(): void {
    this.forgetCut();
    this._streamStatus.set('live');
  }

  private forgetCut(): void {
    clearTimeout(this.cutTimer);
    this.cutTimer = undefined;
  }

  /**
   * Right after a drop the server may have just started, and it says that the PC is off until the PC reaches it: a PC that
   * was connected stays so, and the state is asked again soon.
   */
  private waitsForPc(): boolean {
    if (this._state()?.agentOnline !== true || !this.drop.returning) return false;
    this.planReread();
    return true;
  }

  private applyState(state: TvState, stamp: number): void {
    this.stateStamp = stamp;
    if (!state.agentOnline && this.waitsForPc()) return;
    this.drop.settled();
    this.rereads.stop();
    this.stateWatch.done();
    this.watchWaking(state.connection === 'waking');
    if (state.agentOnline) this._agentUnavailable.set(false);
    // O agente voltou: o que a TV oferece (as capacidades) só chega depois do `hello` dele, então a lista se renova.
    const previous = this._state();
    if (previous && !previous.agentOnline && state.agentOnline) {
      void this.refreshTvs();
      this.shortcutList.restart();
    }
    // O resto de uma resposta pedida antes da queda ainda serve; o elo dela, não.
    this._state.set(stamp < this.linkVoidedAt && state.link ? { ...state, link: null } : state);
    this._seenAt.set(Date.now());
    if (state.agentOnline) this._notConfigured.set(false);
    this.watchPermission();
    this.persistence.persist();
  }

  /** Conta o tempo de "TV ligando"; passado o teto, só outro estado ou o pedido da pessoa (`wake`) recomeça a conta. */
  private watchWaking(waking: boolean): void {
    if (!waking) this.wakingWatch.done();
    else if (!this.wakingWatch.timedOut()) this.wakingWatch.begin();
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

  private saveShortcuts(list: TvShortcut[]): void {
    // Os ícones antes: o estado leva a marca deles.
    if (this.account !== null) this.persistence.saveIcons(this.account, list);
    this.persistence.persist();
  }

  /**
   * A lista de TVs, ou `null` se ela não veio (rota ausente em servidor antigo, sem permissão, sem rede): é só "não sei". No
   * app ela termina com as TVs que só este celular conhece, que valem sozinhas quando uma delas é a em uso e a lista não veio.
   */
  private fetchTvs(): Promise<TvSummary[] | null> {
    return this.phone.listTvs(
      this.account,
      () => this.api.tvs(),
      () => this.listFirst(),
    );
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
      this.phone.listed();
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
      if (this.connected && this.phone.any) void this.wake(false);
      // The first TV of the account may have just been added, with nothing read for it yet.
      this.shortcutList.restart();
      return;
    }
    if (target === this.resolvedId) {
      // A PC took the TV: now the server has a state of it to tell.
      if (this.withoutStream && !this.phone.only()) this.switchTo(target);
      return;
    }
    if (this.phone.entered(this.resolvedId, target)) {
      this.resolvedId = target;
      this.persistence.persist();
    } else this.switchTo(target);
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
    this.shortcutList.forget();
    this.repair.clear();
    this._notConfigured.set(false);
    this._agentUnavailable.set(false);
    this.stateWatch.stop();
    this.stateWatch.timedOut.set(false);
    this.wakingWatch.done();
    this._cleaning.set(false);
    this._lastCleanup.set(null);
    this.schedule.forget();
    this._inFlightKeys.set(0);
    this.turningOn = null;
    this.power.end();
    this.doubt.end();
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
    this.persistence.reset();
    this.listing = false;
    // A primeira conta de uma página que nasce já identificada não espera: não havia nada de outra para esquecer.
    this.listFirst.set(next !== null && this.served);
    this.disconnect();
    this._streamStatus.set('connecting');
    this.persistence.discardLegacy(this.account);
    if (this.started) {
      this.persistence.hydrate();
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

  /**
   * Fatos que uma falha revela sobre o agente (sem aviso): o estado verdadeiro continua vindo do servidor. `asked` é o número
   * do pedido que falhou: se um estado mais novo chegou depois dele, a falha já não diz nada sobre o agora.
   */
  private absorb(failure: TvFailure, asked: number): void {
    if (asked <= this.stateStamp) return;
    if (failure.kind !== 'not-configured' && failure.kind !== 'agent-offline') return;
    if (failure.kind === 'agent-offline' && this.waitsForPc()) return;
    // Falha aceita é o que se sabe de mais novo, com ou sem estado lido: uma leitura pedida antes dela não a desfaz.
    this.stateStamp = asked;
    // Ela também responde à primeira leitura: sem isto o esqueleto ficaria à espera de uma resposta que será descartada.
    this.stateWatch.done();
    if (failure.kind === 'not-configured') this._notConfigured.set(true);
    if (failure.kind === 'agent-offline') {
      // O servidor disse "fora do ar" fora da graça de presença (dentro dela a falha é `agent-reconnecting`, que não entra
      // aqui): é certeza, mesmo sem estado lido ainda.
      this._agentUnavailable.set(true);
      this.wakingWatch.done();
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
}
