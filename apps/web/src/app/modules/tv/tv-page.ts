import {
  Component,
  DestroyRef,
  Injector,
  afterNextRender,
  computed,
  effect,
  inject,
  resource,
  signal,
  untracked,
} from '@angular/core';
import { DOCUMENT } from '@angular/common';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { ControlPage } from './pages/control.page';
import { ViewOnlyPage } from './pages/view-only.page';
import { TV_PANEL_PARAM, TvPanelName, panelFromParam } from './data/tv-panels';
import { FULL_WIDTH_NOTICES } from '../../core/connectivity/full-width-notices';
import { AppHandover } from '../../core/native/app-handover/app-handover.service';
import { AppHandoverTap } from '../../core/native/app-handover/app-handover-tap';
import { SlowCommandWatch } from '../../core/connectivity/slow-command';
import { SessionState } from '../../core/session/session-state';
import { TvApi } from './data/tv-api';
import { TV_CONFIG } from './data/tv-config';
import { TvAccess } from './data/tv-access';
import { TvHelpGuides } from './data/tv-help-guides';
import { NoticeContent, TvNoticeBoard } from './data/tv-notice-board';
import {
  noticeButton,
  noticeLabel,
  otherTvButtonName,
  otherTvDetail,
  pairingDetail,
  permissionOwnerDetail,
  slowDetail,
  toastLabel,
} from './data/tv-notice-texts';
import { TvOwnPcs } from './data/tv-own-pcs';
import { TvPrefs } from './data/tv-prefs';
import { TvRoundKeys } from './data/tv-round-keys';
import { tvShortName } from './data/tv-name';
import { TvStore } from './data/tv-store';
import { AdbPermissionNotice } from './ui/adb-permission';
import { WakeNotice } from './ui/wake-notice';
import { KeyboardPanel } from './panels/keyboard-panel';
import { MoreKeysPanel } from './panels/more-keys-panel';
import { CleanupSheet } from './ui/cleanup-sheet';
import { CustomizeSheet } from './ui/customize-sheet';
import { SuggestionSheet } from './ui/suggestion-sheet';
import { TvHelp } from './ui/tv-help';
import { TvMenu, TvMenuChoice } from './ui/tv-menu';
import { TvAddFlow } from './ui/tv-add-flow';
import { TvSwitcher } from './ui/tv-switcher';
import { PowerSheet, showsSleep } from './ui/power-sheet';
import { PairSheet } from './ui/pair-sheet';
import { TvPickRequest, TvSuggestionRequest } from './ui/shortcut-row';
import { AppsModal } from './ui/apps-modal';
import { TvShortcut, shortcutLabel } from './data/tv-types';
import { PcOffPress } from './input/pc-off-press';
import { TvRetry } from './data/tv-retry';
import { stripText } from './data/tv-status';
import {
  HardwareVolume,
  HardwareVolumeChoice,
  VolumeDirection,
} from '../../shared/input/hardware-volume';
import { ScreenWakeLock } from '../../shared/input/screen-wake-lock';
import { PressFx } from '../../shared/ui/press-fx';
import { StatusIndicator } from './ui/status-indicator';
import { TvIcon } from '../../shared/ui/tv-icon';
import { TvPanel } from './ui/tv-panel';
import { TvNoticeLine } from './tv-page.notice';

/**
 * Até quantas letras o nome cabe numa linha no tamanho inteiro (curto) e no médio. A coluna do meio do cabeçalho é a
 * tela menos duas colunas iguais (a da volta e dos três pontos, e a do ponto de estado e do desligar), então o nome vai encolhendo
 * e, se preciso, passa a usar até duas linhas. Os limites só dependem do número de letras, sem medir a tela.
 */
const TITLE_SHORT_MAX = 6;
const TITLE_MEDIUM_MAX = 12;

/** The controls whose first tap continues in the installed app; the menu stays out, since the choice to not do it is there. */
const HANDOVER_CONTROLS =
  'app-tv-control button:enabled, app-tv-control .pad, app-tv-view-only button:enabled, .power:enabled';

/**
 * Tela única do módulo da TV: cabeçalho (à esquerda voltar ao Início e os três pontos do menu, no meio o nome e à direita o
 * ponto de estado e a energia), o controle e, por cima dele, o menu, os painéis flutuantes de Apps, Teclado e da
 * sugestão de atalho e as folhas de Personalizar, de limpar a TV, de ajuda, de desligar e de trocar de TV. O menu reúne os apps
 * da TV, Personalizar, as ações na própria TV (limpar, entradas, Wi-Fi e configurações) e, para o administrador, gerenciar
 * as TVs; escolher uma linha fecha o menu e só então abre o painel dela, um modal por vez. Sem TV configurada o controle dá
 * lugar a um estado vazio com a ação certa para cada conta. O nome é o apelido
 * que a pessoa deu à TV (tocar nele abre Personalizar) e, com mais de uma TV à vista, o nome fica ao lado de uma seta e
 * tocar nele abre a folha que troca de TV (Personalizar segue no menu). O estado da TV (`TvStore`) é um só; ele só fala com o
 * servidor enquanto esta tela existe (ao sair, o fluxo e o "aquecer" param). Fica na raiz, e não nos `providers`
 * do componente, porque o recurso de providers de componente puxaria código do Angular para o pacote inicial.
 *
 * Os endereços antigos `/tv/apps` e `/tv/teclado` redirecionam para `/tv?painel=...`: ao chegar com esse
 * parâmetro a tela abre o painel e tira o parâmetro do endereço (recarregar não reabre).
 */
@Component({
  selector: 'app-tv-page',
  imports: [
    RouterLink,
    AppHandoverTap,
    AppsModal,
    PcOffPress,
    TvNoticeLine,
    AdbPermissionNotice,
    WakeNotice,
    ControlPage,
    ViewOnlyPage,
    StatusIndicator,
    TvIcon,
    PressFx,
    PowerSheet,
    PairSheet,
    CustomizeSheet,
    CleanupSheet,
    TvPanel,
    TvMenu,
    TvHelp,
    TvSwitcher,
    TvAddFlow,
    SuggestionSheet,
    KeyboardPanel,
    MoreKeysPanel,
  ],
  templateUrl: './tv-page.html',
  styleUrls: ['../../shared/ui/remote-header.css', './tv-page.css'],
})
export class TvPage {
  protected readonly store = inject(TvStore);
  protected readonly prefs = inject(TvPrefs);
  /** O que a conta pode fazer na TV: o que ela não pode, a tela não mostra. */
  protected readonly access = inject(TvAccess);
  protected readonly roundKeys = inject(TvRoundKeys);
  /** A chave do aviso com o motivo dos botões apagados (TV sem resposta, falta a permissão…). */
  protected readonly notices = inject(FULL_WIDTH_NOTICES);
  private readonly helpGuides = inject(TvHelpGuides);
  /** Quem administra pode escolher o computador da TV; o convidado só sabe que falta configurar. */
  private readonly session = inject(SessionState);
  protected readonly isGuest = this.session.isGuest;

  private readonly handover = inject(AppHandover);
  protected readonly handoverControls = HANDOVER_CONTROLS;

  protected readonly powerOpen = signal(false);
  /** A folha de pareamento: só abre pelo toque em "Parear de novo", nunca sozinha. */
  protected readonly pairOpen = signal(false);
  protected readonly customizeOpen = signal(false);
  /** A folha "Limpar a TV?" (a limpeza é um item do menu, e a confirmação mora aqui, como a de desligar). */
  protected readonly cleanupOpen = signal(false);
  /** A folha de ajuda, com os guias que a conta pode abrir. */
  protected readonly helpOpen = signal(false);
  protected readonly menuOpen = signal(false);
  /** A folha que troca de TV, e o título que a abriu (o foco volta a ele). */
  protected readonly switchOpen = signal(false);
  protected readonly switchOpener = signal<HTMLElement | null>(null);
  /** O passo a passo "Conectar nova TV", aberto pela folha de trocar de TV ou pelo menu. */
  protected readonly addOpen = signal(false);
  /** Quem abriu o passo a passo (o título, pela folha de trocar de TV, ou os três pontos, pelo menu): o foco volta a ele. */
  protected readonly addOpener = signal<HTMLElement | null>(null);
  /** "Conectar nova TV" foi tocado: o passo a passo abre quando a folha de trocar terminar de sair. */
  private addWanted = false;
  /** O botão dos três pontos: o menu devolve o foco a ele, e os painéis que abrem pelo menu também. */
  protected readonly menuOpener = signal<HTMLElement | null>(null);
  /** A linha do menu escolhida: o painel dela só abre depois que o menu terminar de sair. */
  private pendingChoice: TvMenuChoice | null = null;
  /** A sugestão de atalho aberta (o app e o botão tocado), ou nada. */
  protected readonly suggestion = signal<TvSuggestionRequest | null>(null);
  private suggestionWantsPicker = false;
  /** O seletor de apps aberto (o atalho a trocar, ou nenhum, e o botão tocado), ou nada. */
  protected readonly picker = signal<TvPickRequest | null>(null);
  /** O "Tentar de Novo" (do aviso e das teclas com o PC desligado). */
  protected readonly tries = inject(TvRetry);
  /** O estado que apaga o controle (PC desligado, sem rede, TV ligando) em uma frase; `null` nos outros. */
  protected readonly strip = computed(() =>
    stripText(this.store.status(), this.store.seenAtText()),
  );
  /** O título que abriu Personalizar, para devolver o foco a ele (o Safari não foca botão ao toque). */
  private customizeOpener: HTMLElement | null = null;
  /** Painel flutuante aberto no momento (um por vez). */
  protected readonly panel = signal<TvPanelName | null>(null);
  /** O botão que abriu o painel (vazio quando o painel abriu pelo endereço). */
  protected readonly panelOpener = signal<HTMLElement | null>(null);

  protected readonly appsTitle = $localize`:@@tv.apps.title:Apps da TV`;
  protected readonly helpTitle = $localize`:@@tv.help.title:Ajuda`;
  protected readonly keyboardTitle = $localize`:@@tv.keyboard.title:Teclado`;
  protected readonly keysTitle = $localize`:@@tv.keys.title:Mais botões`;
  protected readonly menuTitle = $localize`:@@tv.menu.title:Mais opções`;
  protected readonly switchTitle = $localize`:@@tv.switch.title:Escolher a TV`;
  protected readonly addTitle = $localize`:@@tv.add.title:Conectar nova TV`;

  /** A conta dona (a que administra) é a única que troca o computador da TV. */
  protected readonly isOwner = computed(() => !this.isGuest());
  private readonly ownPcs = inject(TvOwnPcs);
  /** Who uses the screen: another account, or the same one with another role, starts over. */
  private readonly who = computed(() => `${this.session.accountId()}:${this.session.role()}`);
  /** The account may connect a TV. Where the entry leads may change with the flow open, so that does not close it. */
  protected readonly canAdd = computed(() => this.ownPcs.entry() !== null);
  /** Pairing the TV again: the administrator, or the owner of the PC that drives it when the TV may ask it for a code. */
  protected readonly canPair = computed(
    () =>
      this.isOwner() || (this.access.prompt() && this.ownPcs.drives(this.store.selectedTv()?.id)),
  );
  /** O botão dos três pontos só existe se o menu tem alguma linha para esta conta. */
  protected readonly hasMenu = computed(
    () =>
      this.access.view() &&
      !this.noPcEver() &&
      (this.access.apps() || this.access.control() || this.isOwner() || this.canAdd()),
  );
  private readonly tvListEmpty = computed(() => this.store.tvs()?.length === 0);
  protected readonly unconfigured = computed(
    () =>
      this.store.status() === 'unconfigured' ||
      (this.tvListEmpty() && this.store.status() === 'agent-off'),
  );
  /** A TV não tem pareamento válido (recusa confirmada ou nunca pareada); quem recomeça o pareamento: `canPair`. */
  protected readonly notPaired = computed(() => this.store.status() === 'not-paired');
  /**
   * "Tentar de Novo" para o agente fora do ar e para a leitura sem resposta: sem rede ou com o servidor acordando a tela já
   * volta sozinha.
   */
  protected readonly canRetry = computed(() => {
    const status = this.store.status();
    return (
      status === 'agent-off' ||
      status === 'pc-off' ||
      status === 'unresponsive' ||
      status === 'tv-unreachable'
    );
  });

  /** O que falta é o "Permitir" na TV: a ação é fazer a TV mostrar o pedido, de quem controla. */
  protected readonly canAskPermission = computed(
    () => this.store.status() === 'permission-needed' && this.access.control(),
  );

  /** O nome da TV que responde enquanto a em uso está fora, como aparece na folha de trocar de TV. */
  private readonly otherTvName = computed(() => {
    const tv = this.store.otherTv();
    return tv && (this.prefs.nameOf(tv) || tvShortName(tv, this.store.tvs() ?? []));
  });

  /** Há um desligamento agendado (esperando ou já disparando): o botão de energia ganha o relógio miúdo. */
  protected readonly scheduled = computed(() => {
    const active = this.store.powerSchedule();
    return active !== null && (active.status === 'pending' || active.status === 'dispatching');
  });
  /**
   * Quem só controla a TV (sem a permissão de desligar) também vê o botão de energia, para chegar ao "Apagar a Tela", em
   * toda TV que tem o Modo Dormir (não a Samsung): sem isso o botão abriria uma folha vazia.
   */
  protected readonly sleepOnly = computed(
    () =>
      this.access.control() && !this.access.power() && showsSleep(this.store.selectedTv()?.kind),
  );
  protected readonly powerLabel = computed(() =>
    !this.access.power()
      ? $localize`:@@tv.power.label-sleep:Apagar a tela da TV`
      : this.scheduled()
        ? $localize`:@@tv.power.label-scheduled:Desligar a TV, há desligamento agendado`
        : $localize`:@@tv.power.label:Desligar a TV`,
  );
  /**
   * Quantos botões tem o lado mais cheio do cabeçalho (a volta e os três pontos à esquerda; o ponto de estado e o desligar à
   * direita): as duas colunas dos lados têm a largura dele, e o nome fica no centro da tela.
   */
  protected readonly sideCount = computed(() =>
    Math.max(
      1 + (this.hasMenu() ? 1 : 0),
      (this.access.view() ? 1 : 0) + (this.access.power() ? 1 : 0),
    ),
  );

  /** Tamanho do nome no cabeçalho: o CSS escolhe a letra e as linhas por esta classe. */
  protected readonly titleSize = computed<'short' | 'medium' | 'long'>(() => {
    const letters = this.prefs.title().length;
    if (letters <= TITLE_SHORT_MAX) return 'short';
    return letters <= TITLE_MEDIUM_MAX ? 'medium' : 'long';
  });

  /** O nome do título falado pelo leitor de tela: o apelido e o que o toque faz. */
  protected readonly titleLabel = computed(() => {
    const name = this.prefs.title();
    return this.store.multiple()
      ? $localize`:@@tv.header.switch:${name}:name:, trocar de TV`
      : $localize`:@@tv.header.customize:${name}:name:, personalizar`;
  });
  /** Com várias TVs o nome é o seletor (qualquer conta que veja a TV); com uma só, é o atalho para Personalizar (de quem controla). */
  protected readonly titleAction = computed<'switch' | 'customize' | null>(() => {
    if (this.store.multiple()) return 'switch';
    return this.access.control() && !this.noPcEver() ? 'customize' : null;
  });

  /** Com um painel aberto o resultado das ações é dele: é o painel que o fala e que o pede à linha de aviso. */
  private readonly showToast = computed(
    () =>
      this.panel() === null &&
      !this.powerOpen() &&
      !this.customizeOpen() &&
      !this.cleanupOpen() &&
      !this.helpOpen() &&
      !this.menuOpen() &&
      !this.switchOpen() &&
      !this.addOpen() &&
      this.suggestion() === null &&
      this.picker() === null,
  );

  private readonly board = inject(TvNoticeBoard);
  private readonly slowWatch = inject(SlowCommandWatch);
  /** What there is to say about the TV as it is now: a state that dims the remote, the reason of the dimmed buttons or nothing. */
  private readonly stateNotice = computed<'strip' | 'reason' | null>(() => {
    if (!this.access.view() || this.noPcEver() || this.unconfigured()) {
      // Both need a TV to talk about.
      return null;
    }
    if (this.strip()) return 'strip';
    const some = this.access.control() || this.access.power() || this.access.launch();
    return this.notices.tvReasonRow && !this.notPaired() && some && this.store.disabledReason()
      ? 'reason'
      : null;
  });
  /** Another TV answers while the one in use is out of reach. */
  private readonly offeredTv = computed(() =>
    this.access.view() && !this.noPcEver() && !this.unconfigured() ? this.store.otherTv() : null,
  );
  private stateContent(): NoticeContent | null {
    const kind = this.stateNotice();
    if (kind === null) return null;
    const detail = this.store.disabledReason() ?? this.strip() ?? '';
    if (kind === 'reason') return this.reasonContent(detail);
    if (this.store.pcOff()) {
      return {
        level: 'action',
        label: noticeLabel('failed'),
        detail,
        busy: this.tries.retrying(),
        button: { text: noticeButton('retry'), run: () => this.tries.press() },
      };
    }
    return this.store.status() === 'offline'
      ? { level: 'error', label: noticeLabel('offline'), detail }
      : { level: 'progress', label: noticeLabel('starting'), detail, busy: true };
  }

  private reasonContent(detail: string): NoticeContent {
    const status = this.store.status();
    if (status === 'permission-needed') {
      return this.canAskPermission()
        ? {
            level: 'action',
            label: noticeLabel('accept'),
            detail,
            button: { text: noticeButton('ask'), run: () => this.store.askPermission() },
          }
        : { level: 'error', label: noticeLabel('owner'), detail: permissionOwnerDetail() };
    }
    const silent = status === 'unresponsive' || status === 'tv-unreachable';
    const label = noticeLabel(silent ? 'silent' : 'failed');
    if (!this.canRetry()) return { level: 'error', label, detail };
    const retrying = this.tries.retrying();
    return {
      level: 'action',
      label,
      detail,
      busy: retrying,
      button: {
        text: noticeButton('retry'),
        disabled: retrying,
        run: () => void this.tries.run(),
      },
    };
  }

  private claimNotices(): void {
    this.board.host();
    this.board.claim('tv-state', () => this.stateContent());
    this.board.claim('other-tv', () => {
      const other = this.offeredTv();
      const name = this.otherTvName();
      if (!other || !name) return null;
      return {
        level: 'action',
        label: noticeLabel('other-tv'),
        detail: otherTvDetail(name),
        button: {
          text: noticeButton('use'),
          name: otherTvButtonName(name),
          run: () => this.store.selectTv(other.id),
        },
      };
    });
    this.board.claim('pairing', () => {
      if (!this.access.view() || this.noPcEver() || this.unconfigured() || !this.notPaired()) {
        return null;
      }
      const canPair = this.canPair();
      return {
        level: 'action',
        label: noticeLabel(canPair ? 'pair' : 'owner'),
        detail: pairingDetail(canPair),
        button: canPair
          ? { text: noticeButton('pair'), run: () => this.pairOpen.set(true) }
          : undefined,
      };
    });
    this.board.claim('toast', () => {
      const notice = this.showToast() ? this.store.notice() : null;
      // What worked is already in front of the person: it is only spoken (`spoken`).
      if (notice?.kind !== 'error') return null;
      return { level: 'error', label: noticeLabel(toastLabel(notice.text)), detail: notice.text };
    });
    this.board.claim('slow', () =>
      this.slowWatch.isSlow('tv')
        ? { level: 'error', label: noticeLabel('silent'), detail: slowDetail() }
        : null,
    );
  }

  /** What went well, for screen readers only. */
  protected readonly spoken = computed(() => {
    const notice = this.showToast() ? this.store.notice() : null;
    return notice?.kind === 'info' ? notice.text : null;
  });

  private readonly injector = inject(Injector);
  // A lista de TVs não confirma se há um PC pareado, e o identificador do agente é oculto para convidados.
  private readonly pairedPcMissing = resource({
    params: () => {
      if (!this.isOwner() || !this.access.view() || !this.tvListEmpty() || !this.unconfigured()) {
        return undefined;
      }
      return this.session.accountId() ?? undefined;
    },
    loader: async () => {
      try {
        return !(await this.injector.get(TvApi).hasPcPairingHistory());
      } catch {
        return false;
      }
    },
    defaultValue: false,
  });
  protected readonly noPcEver = this.pairedPcMissing.value;
  /** The phone stays on while the controls are in front of the person: not on empty states, guides or the add flow. */
  private readonly doc = inject(DOCUMENT);
  private readonly wakeLock = new ScreenWakeLock(this.doc);
  private readonly remoteShows = computed(
    () =>
      this.access.view() &&
      this.access.control() &&
      !this.noPcEver() &&
      !this.unconfigured() &&
      this.store.selectedTv() !== null &&
      this.store.status() !== 'loading' &&
      !this.helpOpen() &&
      !this.addOpen(),
  );
  private readonly keepsAwake = computed(() => this.prefs.keepAwake() && this.remoteShows());
  private readonly config = inject(TV_CONFIG);
  /** Inside the Android app the phone's volume buttons act on the TV while the remote is shown and the TV is connected. */
  protected readonly volumeKeys = new HardwareVolume(
    this.doc,
    (key, repeat) => this.onVolumeKey(key, repeat),
    this.config.repeatIntervalMs,
  );
  protected readonly volumeKeysChoice = inject(HardwareVolumeChoice);
  private readonly takesVolumeKeys = computed(
    () =>
      this.volumeKeysChoice.enabled() &&
      this.remoteShows() &&
      this.store.canSend() &&
      this.store.status() === 'hot',
  );
  /** The TV refused a key of the press in course: the button may still be held, but it stops repeating. */
  private volumePressFailed = false;
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);

  constructor() {
    this.claimNotices();
    // O store só abre o fluxo e começa a "aquecer" quando a tela nasce e para quando ela é destruída.
    this.store.start();
    inject(DestroyRef).onDestroy(() => {
      this.store.stop();
      this.wakeLock.stop();
      this.volumeKeys.stop();
    });
    effect(() => {
      if (this.keepsAwake()) this.wakeLock.start();
      else this.wakeLock.stop();
    });
    effect(() => {
      if (this.takesVolumeKeys()) this.volumeKeys.start();
      else this.volumeKeys.stop();
    });

    this.route.queryParamMap.pipe(takeUntilDestroyed()).subscribe((params) => {
      const requested = panelFromParam(params.get(TV_PANEL_PARAM));
      const cameBack = params.has(this.handover.mark);
      if (cameBack) this.handover.cameBack();
      if (requested === null && !cameBack) return;
      // O endereço antigo não abre o que os botões escondem: sem permissão o painel não abre, mas o parâmetro sai igual.
      if (requested !== null && this.canOpen(requested)) {
        this.panelOpener.set(null);
        this.panel.set(requested);
      }
      void this.router.navigate([], {
        relativeTo: this.route,
        queryParams: { [TV_PANEL_PARAM]: null, [this.handover.mark]: null },
        queryParamsHandling: 'merge',
        replaceUrl: true,
      });
    });

    // The own PCs, read when the screen opens for another account and again when the TV loses its pairing.
    effect(() => {
      this.session.accountId();
      this.notPaired();
      if (this.isGuest() && this.access.view()) untracked(() => void this.ownPcs.load());
    });

    // Another account (or none) took the session: what the previous one was doing closes and its choices are forgotten.
    let who = this.who();
    effect(() => {
      const now = this.who();
      if (now === who) return;
      who = now;
      this.addOpen.set(false);
      this.pairOpen.set(false);
      this.addWanted = false;
      this.pendingChoice = null;
    });

    // A sessão pode trazer outra lista de permissões com a tela aberta: o que a pessoa deixou de poder usar fecha, em vez
    // de ficar aberto (ou de reaparecer se a permissão voltar).
    effect(() => {
      const noPc = this.noPcEver();
      if (noPc || (!this.access.power() && !this.sleepOnly())) this.powerOpen.set(false);
      if (noPc || !this.access.control()) this.customizeOpen.set(false);
      if (!this.access.cleanup()) this.cleanupOpen.set(false);
      if (!this.hasMenu()) {
        this.menuOpen.set(false);
        // Uma escolha que ficou pendente não pode sobreviver ao menu que a fez: ela dispararia no próximo fechamento.
        this.pendingChoice = null;
      }
      if (!this.store.multiple()) this.switchOpen.set(false);
      if (!this.canAdd()) this.addOpen.set(false);
      if (!this.canPair()) this.pairOpen.set(false);
      if (!this.access.editShortcuts()) {
        this.suggestion.set(null);
        this.picker.set(null);
      }
      const apps = this.access.apps();
      const text = this.access.text();
      const keys = this.access.control() && this.roundKeys.more().length > 0;
      this.panel.update((open) =>
        noPc ||
        (open === 'apps' && !apps) ||
        (open === 'keyboard' && !text) ||
        (open === 'keys' && !keys)
          ? null
          : open,
      );
    });
  }

  /** The same rules as the volume keys on the screen: a repeat waits its turn, and a failure ends the repetition. */
  private onVolumeKey(key: VolumeDirection, repeat: boolean): void {
    if (!repeat) this.volumePressFailed = false;
    else if (this.volumePressFailed || this.store.inFlightKeys() >= this.config.maxKeysInFlight) {
      return;
    }
    void this.store.sendKey(key === 'up' ? 'VOLUME_UP' : 'VOLUME_DOWN').then((ok) => {
      if (!ok) this.volumePressFailed = true;
    });
  }

  private canOpen(panel: TvPanelName): boolean {
    if (this.noPcEver()) return false;
    if (panel === 'keys') return this.access.control() && this.roundKeys.more().length > 0;
    return panel === 'apps' ? this.access.apps() : this.access.text();
  }

  protected open(panel: TvPanelName, opener: HTMLElement): void {
    this.panelOpener.set(opener);
    this.panel.set(panel);
  }

  protected closePanel(): void {
    this.panel.set(null);
  }

  protected openCustomize(opener: HTMLElement): void {
    this.customizeOpener = opener;
    this.customizeOpen.set(true);
  }

  protected openSwitch(opener: HTMLElement): void {
    // Uma folha que sumiu sem sair (a conta ficou com uma TV só) não deixa o pedido para a próxima.
    this.addWanted = false;
    this.switchOpener.set(opener);
    this.switchOpen.set(true);
  }

  /** Escolheu uma TV: troca e fecha a folha (a tela de trás já mostra "conectando" até a nova responder). */
  protected pickTv(id: string, sheet: TvPanel): void {
    this.store.selectTv(id);
    sheet.close();
  }

  /**
   * "Conectar nova TV": a folha de trocar sai e o passo a passo entra no lugar dela, só depois que a saída terminar
   * (`switchClosed`): um modal por vez.
   */
  protected openAdd(sheet: TvPanel): void {
    this.addWanted = true;
    sheet.close();
  }

  protected switchClosed(): void {
    this.switchOpen.set(false);
    const wanted = this.addWanted;
    this.addWanted = false;
    if (!wanted || !this.canAdd()) return;
    // A conta pode mudar (ou perder o módulo) entre a saída da folha e a abertura do passo a passo.
    const who = this.who();
    this.addOpener.set(this.switchOpener());
    afterNextRender(() => this.addOpen.set(this.canAdd() && who === this.who()), {
      injector: this.injector,
    });
  }

  protected openMenu(opener: HTMLElement): void {
    // Cada menu aberto começa sem escolha: um Esc ou um toque fora nunca dispara a de um menu anterior.
    this.pendingChoice = null;
    this.menuOpener.set(opener);
    this.menuOpen.set(true);
  }

  /** Uma linha do menu: guarda a escolha e fecha o menu; o painel dela abre quando a saída terminar (`menuClosed`). */
  protected chooseFromMenu(choice: TvMenuChoice, menu: TvPanel): void {
    this.pendingChoice = choice;
    menu.close();
  }

  protected menuClosed(): void {
    this.menuOpen.set(false);
    const choice = this.pendingChoice;
    this.pendingChoice = null;
    // A conta pode ter perdido a permissão (ou a TV, a capacidade) durante a saída do menu: o que não vale mais não roda.
    if (choice && !this.canChoose(choice)) return;
    if (choice === 'network' || choice === 'settings' || choice === 'inputs') {
      this.runOnTv(choice);
      return;
    }
    const opener = this.menuOpener();
    const who = this.who();
    if (!choice || !opener) return;
    // Com o menu ainda no DOM a tela está inerte: o painel seguinte só abre depois que ele sair.
    afterNextRender(
      () => {
        // E de novo: a saída do menu e a abertura do próximo painel são dois momentos, e a permissão pode cair entre eles.
        if (who !== this.who() || !this.canChoose(choice)) return;
        if (choice === 'customize') this.openCustomize(opener);
        else if (choice === 'add') {
          this.addOpener.set(opener);
          this.addOpen.set(true);
        } else if (choice === 'cleanup') this.cleanupOpen.set(true);
        else if (choice === 'help') this.helpOpen.set(true);
        else this.open(choice, opener);
      },
      { injector: this.injector },
    );
  }

  /** A linha do menu escolhida ainda vale para esta conta e esta TV (as mesmas condições que a mostram). */
  private canChoose(choice: TvMenuChoice): boolean {
    switch (choice) {
      case 'apps':
        return this.access.apps();
      case 'keys':
        return this.canOpen('keys');
      case 'customize':
        return this.access.control();
      case 'cleanup':
        return this.access.cleanup();
      case 'help':
        return this.hasMenu() && (this.helpGuides.list().length > 0 || this.helpGuides.hasTour());
      case 'network':
      case 'settings':
        return this.access.settings();
      case 'inputs':
        return this.access.inputs();
      case 'add':
        return this.canAdd() && (this.isGuest() || !this.unconfigured());
    }
  }

  /**
   * Uma ação do menu que acontece na própria TV, só por este toque: a tela de rede, as configurações ou a lista de entradas
   * (a mesma tecla de fonte do controle). O aviso de sucesso ou de erro aparece na tela, já sem o menu.
   */
  private runOnTv(choice: 'network' | 'settings' | 'inputs'): void {
    if (choice === 'inputs') {
      void this.store.sendKey('INPUT');
      return;
    }
    void this.store.openSettings(choice === 'network' ? 'WIFI' : 'SETTINGS');
  }

  protected openSuggestion(request: TvSuggestionRequest): void {
    this.suggestion.set(request);
  }

  protected openPicker(request: TvPickRequest): void {
    this.picker.set(request);
  }

  protected appName(shortcut: TvShortcut): string {
    return shortcutLabel(shortcut);
  }

  /** O painel da sugestão pediu o seletor: fecha primeiro, abre o seletor depois (um modal por vez). */
  protected suggestionToPicker(panel: TvPanel): void {
    this.suggestionWantsPicker = true;
    panel.close();
  }

  protected suggestionClosed(): void {
    const request = this.suggestion();
    this.suggestion.set(null);
    const wantsPicker = this.suggestionWantsPicker;
    this.suggestionWantsPicker = false;
    if (!wantsPicker || !request) return;
    afterNextRender(() => this.picker.set({ replacing: null, opener: request.opener }), {
      injector: this.injector,
    });
  }

  /** A folha de limpar saiu: o foco volta ao botão dos três pontos, de onde ela veio. */
  protected closeCleanup(): void {
    this.cleanupOpen.set(false);
    afterNextRender(() => this.menuOpener()?.focus({ preventScroll: true }), {
      injector: this.injector,
    });
  }

  protected closeCustomize(): void {
    this.customizeOpen.set(false);
    // Com a folha ainda no DOM a tela está inerte e o foco não entra: devolve-o depois que ela sair.
    afterNextRender(() => this.customizeOpener?.focus({ preventScroll: true }), {
      injector: this.injector,
    });
  }
}
