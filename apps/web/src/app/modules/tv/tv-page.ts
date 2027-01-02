import {
  ChangeDetectorRef,
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  effect,
  inject,
  linkedSignal,
  resource,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { DOCUMENT } from '@angular/common';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { ControlPage } from './pages/control.page';
import { ViewOnlyPage } from './pages/view-only.page';
import { TV_PANEL_PARAM, TvPanelName, panelFromParam } from './data/tv-panels';
import { TV_CHOICE_PARAM } from '../../core/tv-permission/tv-choice';
import { AppHandover } from '../../core/native/app-handover/app-handover.service';
import { AppHandoverTap } from '../../core/native/app-handover/app-handover-tap';
import { SessionState } from '../../core/session/session-state';
import { TvApi } from './data/tv-api';
import { TvAccess } from './data/tv-access';
import { TvAutoCleanup } from './data/tv-auto-cleanup';
import { TV_CONFIG } from './data/tv-config';
import { TvHelpGuides } from './data/tv-help-guides';
import { TvPcHandover } from './data/tv-pc-handover';
import { TvPcOffer } from './data/tv-pc-offer';
import { TvPhoneAccess } from './data/tv-phone-access';
import { TvOwnPcs } from './data/tv-own-pcs';
import { TvPrefs } from './data/tv-prefs';
import { TvRoundKeys } from './data/tv-round-keys';
import { TvPcOpen } from './data/tv-pc-open';
import { TvStore, appOnlyText, awayText } from './data/tv-store';
import { AdbPermissionNotice } from './ui/adb-permission';
import { WakeNotice } from './ui/wake-notice';
import { KeyboardPanel } from './panels/keyboard-panel';
import { MoreKeysPanel } from './panels/more-keys-panel';
import { CleanupSheet } from './ui/cleanup-sheet';
import { InputSheetRequest } from './ui/input-button';
import { InputSheet } from './ui/input-sheet';
import { CustomizeSheet } from './ui/customize-sheet';
import { SuggestionSheet } from './ui/suggestion-sheet';
import { TvHelp } from './ui/tv-help';
import { TvMenu, TvMenuChoice } from './ui/tv-menu';
import { TvAddFlow, TvGetApp } from './ui/tv-add-flow';
import { TvPcSearch } from './ui/tv-pc-search';
import { TvSwitcher } from './ui/tv-switcher';
import { PowerSheet } from './ui/power-sheet';
import { PairSheet } from './ui/pair-sheet';
import { PcAccessSheet } from './ui/pc-access-sheet';
import { TvPickRequest, TvSuggestionRequest } from './ui/shortcut-row';
import { AppsModal } from './ui/apps-modal';
import type { AddPc } from './data/tv-add-api';
import { TvShortcut, TvSummary, shortcutLabel } from './data/tv-types';
import { PcOffPress } from './input/pc-off-press';
import { TvRetry } from './data/tv-retry';
import { powerWaitText, stripText, turnOnText } from './data/tv-status';
import { HardwareVolumeChoice } from '../../shared/input/hardware-volume';
import { ScreenWakeLock } from '../../shared/input/screen-wake-lock';
import { AdminMark } from '../../shared/ui/admin-mark';
import { PressFx } from '../../shared/ui/press-fx';
import { StatusIndicator } from './ui/status-indicator';
import { ScheduleClock } from '../../shared/ui/schedule-clock';
import { TvIcon } from '../../shared/ui/tv-icon';
import { TvPanel } from './ui/tv-panel';
import { TvPageClaims } from './tv-page-claims';
import { TvPageHeader } from './tv-page-header';
import { TvPageVolumeKeys } from './tv-page-volume-keys';
import { TvNoticeLine } from './tv-page.notice';

/** The controls whose first tap continues in the installed app; the menu stays out, since the choice to not do it is there. */
const HANDOVER_CONTROLS =
  'app-tv-control button:enabled, app-tv-control .pad, app-tv-view-only button:enabled, .power:enabled';

/**
 * Tela única do módulo da TV: cabeçalho (à esquerda voltar ao Início e os três pontos do menu, no meio o nome e à direita o
 * ponto de estado e a energia), o controle e, por cima dele, o menu, a barra do Teclado (que deixa o controle vivo), os painéis
 * flutuantes de Apps e da sugestão de atalho e as folhas de Personalizar, de limpar a TV, de ajuda, de desligar e de trocar de TV. O menu reúne os apps
 * da TV, Personalizar, as ações na própria TV (limpar e Wi-Fi) e, para o administrador, gerenciar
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
    AdminMark,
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
    ScheduleClock,
    TvIcon,
    PressFx,
    PowerSheet,
    PairSheet,
    PcAccessSheet,
    CustomizeSheet,
    CleanupSheet,
    InputSheet,
    TvPanel,
    TvMenu,
    TvHelp,
    TvSwitcher,
    TvAddFlow,
    TvPcSearch,
    TvGetApp,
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
  private readonly helpGuides = inject(TvHelpGuides);
  /** Quem administra pode escolher o computador da TV; o convidado só sabe que falta configurar. */
  private readonly session = inject(SessionState);
  protected readonly isGuest = this.session.isGuest;

  private readonly handover = inject(AppHandover);
  protected readonly handoverControls = HANDOVER_CONTROLS;

  protected readonly powerOpen = signal(false);
  /** A folha de pareamento: só abre pelo toque em "Parear de novo", nunca sozinha. */
  protected readonly pairOpen = signal(false);
  /** The TV whose permission goes to a PC, and the PCs: kept while the sheet is open, whatever the list says meanwhile. */
  protected readonly pcAccess = signal<{
    readonly tv: TvSummary;
    readonly pcs: readonly AddPc[];
    readonly typing?: true;
  } | null>(null);
  protected readonly customizeOpen = signal(false);
  /** A folha "Limpar a TV?" (a limpeza é um item do menu, e a confirmação mora aqui, como a de desligar). */
  protected readonly cleanupOpen = signal(false);
  /** A folha das entradas, só desta TV e desta conta: com outra ela fecha. */
  protected readonly inputsOpen = linkedSignal({
    source: () => `${this.who()} ${this.store.selectedTv()?.id}`,
    computation: () => false,
  });
  protected readonly inputsOpener = signal<HTMLElement | null>(null);
  /** A folha de ajuda, com os guias que a conta pode abrir. */
  protected readonly helpOpen = signal(false);
  protected readonly menuOpen = signal(false);
  /** A folha que troca de TV, e o título que a abriu (o foco volta a ele). */
  protected readonly switchOpen = signal(false);
  protected readonly switchOpener = signal<HTMLElement | null>(null);
  /** O passo a passo "Conectar nova TV", aberto pela folha de trocar de TV, pelo menu ou pela tela sem TV nenhuma. */
  protected readonly addOpen = signal(false);
  /** Quem abriu o passo a passo (o título, pela folha de trocar de TV, ou os três pontos, pelo menu): o foco volta a ele. */
  protected readonly addOpener = signal<HTMLElement | null>(null);
  /** The TV the step by step was opened to choose again, by the address. */
  protected readonly addFor = signal<string | undefined>(undefined);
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
  /** A barra do Teclado está aberta; ao contrário dos painéis, o controle segue vivo com ela. */
  protected readonly typing = computed(() => this.panel() === 'keyboard' && this.access.text());
  private readonly keyboard = viewChild(KeyboardPanel);

  protected readonly appsTitle = $localize`:@@tv.apps.title:Apps da TV`;
  protected readonly inputsTitle = $localize`:@@tv.inputs.title:Entradas da TV`;
  protected readonly helpTitle = $localize`:@@tv.help.title:Ajuda`;
  protected readonly keysTitle = $localize`:@@tv.keys.title:Mais botões`;
  protected readonly menuTitle = $localize`:@@tv.menu.title:Mais opções`;
  protected readonly switchTitle = $localize`:@@tv.switch.title:Escolher a TV`;
  protected readonly addTitle = $localize`:@@tv.add.title:Conectar nova TV`;

  /** A conta dona (a que administra) é a única que troca o computador da TV. */
  protected readonly isOwner = computed(() => !this.isGuest());
  private readonly ownPcs = inject(TvOwnPcs);
  private readonly pcOffer = inject(TvPcOffer);
  private readonly phoneAccess = inject(TvPhoneAccess);
  protected readonly pcOpen = inject(TvPcOpen);
  /** Who uses the screen: another account, or the same one with another role, starts over. */
  private readonly who = computed(() => `${this.session.accountId()}:${this.session.role()}`);
  /** The account may connect a TV. Where the entry leads may change with the flow open, so that does not close it. */
  protected readonly canAdd = computed(() => this.ownPcs.entry() !== null);
  /** Only a phone reaches the TV: whoever controls it pairs their own. */
  private readonly pairsByPhone = computed(
    () => this.access.control() && this.store.selectedTv()?.appOnly === true,
  );
  /** Pairing the TV again: the administrator, or the owner of the PC that drives it when the TV may ask it for a code. */
  protected readonly canPair = computed(
    () =>
      this.isOwner() ||
      this.pairsByPhone() ||
      (this.access.prompt() && this.ownPcs.drives(this.store.selectedTv()?.id)),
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
  /** Uma TV sem PC que nada nesta tela alcança: `pair` se este celular pode parear com ela. */
  protected readonly withoutPc = computed<'pair' | 'elsewhere' | null>(() => {
    const status = this.store.status();
    // Its PC took it and is starting again: until then the page stays as it was.
    if (this.pcOpen.returning()) return 'elsewhere';
    if (status === 'app-unpaired' && this.access.control()) return 'pair';
    return status === 'app-only' || status === 'app-unpaired' ? 'elsewhere' : null;
  });
  protected readonly appOnly = appOnlyText();
  protected readonly away = awayText();
  /** A TV não tem pareamento válido (recusa confirmada ou nunca pareada); quem recomeça o pareamento: `canPair`. */
  protected readonly notPaired = computed(() => this.store.status() === 'not-paired');
  /**
   * Com um painel aberto o resultado das ações é dele: é o painel que o fala e que o pede à linha de aviso. O Teclado não
   * cobre o controle, então a tecla que falha com ele aberto segue avisando aqui.
   */
  private readonly showToast = computed(
    () =>
      (this.panel() === null || this.typing()) &&
      !this.powerOpen() &&
      this.pcAccess() === null &&
      !this.customizeOpen() &&
      !this.cleanupOpen() &&
      !this.inputsOpen() &&
      !this.helpOpen() &&
      !this.menuOpen() &&
      !this.switchOpen() &&
      !this.addOpen() &&
      this.suggestion() === null &&
      this.picker() === null,
  );

  /** What went well, or the wait for a power tap, for screen readers only. */
  protected readonly spoken = computed(() => {
    const notice = this.showToast() ? this.store.notice() : null;
    if (notice) return notice.kind === 'info' ? notice.text : null;
    const expected = this.store.expectedPower();
    return expected && powerWaitText(expected);
  });

  private readonly injector = inject(Injector);
  private readonly changes = inject(ChangeDetectorRef);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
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
  private readonly header = new TvPageHeader({
    store: this.store,
    prefs: this.prefs,
    access: this.access,
    hasMenu: this.hasMenu,
    noPcEver: this.noPcEver,
  });
  protected readonly scheduled = this.header.scheduled;
  protected readonly sleepOnly = this.header.sleepOnly;
  protected readonly turnsOn = this.header.turnsOn;
  protected readonly expectedPower = this.header.expected;
  /** The PC of this TV is on another one, and can turn it on from there: not once it is on its way back. */
  protected readonly parkedTurnsOn = computed(
    () =>
      this.store.selectedTv()?.away === true &&
      !this.pcOpen.returning() &&
      (this.turnsOn() || this.expectedPower() === 'on'),
  );
  protected readonly tries = inject(TvRetry);
  protected readonly turnOnLabel = turnOnText();
  protected readonly turningOnLabel = powerWaitText('on');
  protected readonly tvGray = this.header.tvGray;
  protected readonly tvOffDim = inject(TV_CONFIG).tvOffDim;
  protected readonly powerShown = this.header.powerShown;
  protected readonly powerEnabled = this.header.powerEnabled;
  protected readonly powerLabel = this.header.powerLabel;
  protected readonly sideCount = this.header.sideCount;
  protected readonly titleSize = this.header.titleSize;
  protected readonly titleLabel = this.header.titleLabel;
  protected readonly titleAction = this.header.titleAction;
  /** The phone stays on while the controls are in front of the person: not on empty states, guides or the add flow. */
  private readonly wakeLock = new ScreenWakeLock(inject(DOCUMENT));
  private readonly remoteShows = computed(
    () =>
      this.access.view() &&
      this.access.control() &&
      !this.noPcEver() &&
      !this.unconfigured() &&
      this.withoutPc() === null &&
      this.store.selectedTv() !== null &&
      this.store.status() !== 'loading' &&
      !this.helpOpen() &&
      !this.addOpen(),
  );
  private readonly keepsAwake = computed(() => this.prefs.keepAwake() && this.remoteShows());
  protected readonly volumeKeys = new TvPageVolumeKeys(this.remoteShows);
  protected readonly volumeKeysChoice = inject(HardwareVolumeChoice);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);

  constructor() {
    new TvPageClaims({
      strip: this.strip,
      noPcEver: this.noPcEver,
      unconfigured: computed(() => this.unconfigured() || this.withoutPc() !== null),
      notPaired: this.notPaired,
      canPair: this.canPair,
      showToast: this.showToast,
      openPairing: () => this.pairOpen.set(true),
      offersPc: computed(
        () => this.remoteShows() && this.pcAccess() === null && this.pcOffer.line(),
      ),
      openPcAccess: () => this.openPcAccess(),
      takesCode: computed(() => this.remoteShows() && this.pcAccess() === null),
      openPcCode: () => this.openPcCode(),
    }).claim();
    // O store só abre o fluxo e começa a "aquecer" quando a tela nasce e para quando ela é destruída.
    this.store.start();
    this.pcOpen.start();
    inject(TvPcHandover).start();
    inject(TvAutoCleanup).start(inject(DestroyRef));
    inject(DestroyRef).onDestroy(() => {
      this.store.stop();
      this.wakeLock.stop();
    });
    effect(() => {
      if (this.keepsAwake()) this.wakeLock.start();
      else this.wakeLock.stop();
    });

    inject(InputSheetRequest)
      .asked.pipe(takeUntilDestroyed())
      .subscribe((button) => this.openInputs(button));

    this.route.queryParamMap.pipe(takeUntilDestroyed()).subscribe((params) => {
      const requested = panelFromParam(params.get(TV_PANEL_PARAM));
      const cameBack = params.has(this.handover.mark);
      if (cameBack) this.handover.cameBack();
      const choose = params.get(TV_CHOICE_PARAM);
      if (requested === null && !cameBack && choose === null) return;
      if (choose !== null && this.canAdd()) {
        this.addFor.set(choose);
        this.addOpener.set(null);
        this.addOpen.set(true);
      }
      // O endereço antigo não abre o que os botões escondem: sem permissão o painel não abre, mas o parâmetro sai igual.
      if (requested !== null && this.canOpen(requested)) {
        this.panelOpener.set(null);
        this.panel.set(requested);
      }
      void this.router.navigate([], {
        relativeTo: this.route,
        queryParams: {
          [TV_PANEL_PARAM]: null,
          [TV_CHOICE_PARAM]: null,
          [this.handover.mark]: null,
        },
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
      this.addFor.set(undefined);
      this.pairOpen.set(false);
      this.pcAccess.set(null);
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

  private canOpen(panel: TvPanelName): boolean {
    if (this.noPcEver()) return false;
    if (panel === 'keys') return this.access.control() && this.roundKeys.more().length > 0;
    return panel === 'apps' ? this.access.apps() : this.access.text();
  }

  protected open(panel: TvPanelName, opener: HTMLElement): void {
    this.panelOpener.set(opener);
    this.panel.set(panel);
  }

  /**
   * A tecla Teclado alterna. Com a barra aberta, fecha. Fechada, desenha a barra e põe o foco no campo dentro do próprio
   * toque: fora dele o iOS não abre o teclado do aparelho.
   */
  protected toggleKeyboard(opener: HTMLElement): void {
    if (this.typing()) return this.closeKeyboard();
    this.open('keyboard', opener);
    this.changes.detectChanges();
    this.keyboard()?.focus();
  }

  /** O foco volta à tecla que abriu a barra, também quando ela abriu pelo endereço. */
  protected closeKeyboard(): void {
    const key =
      this.panelOpener() ??
      this.host.nativeElement.querySelector<HTMLElement>('app-tv-bottom-keys .keyboard');
    this.closePanel();
    key?.focus({ preventScroll: true });
  }

  /**
   * Tocar numa tecla do controle não tira o foco do campo, então o teclado do aparelho não fecha. A tecla Teclado é a
   * exceção: ela fecha a barra, e segurar o foco no campo até o clique deixaria nela o anel de foco de quem usa o teclado.
   */
  protected keepTyping(event: Event): void {
    if ((event.target as Element).closest('app-tv-bottom-keys .keyboard')) return;
    if (this.keyboard()?.focused()) event.preventDefault();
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
    this.pcOpen.choose(id);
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

  /** The empty state opens the step by step at once: there is no sheet to leave first. */
  protected openFirstAdd(opener: HTMLElement): void {
    this.addOpener.set(opener);
    this.addOpen.set(true);
  }

  protected addClosed(): void {
    this.addOpen.set(false);
    this.addFor.set(undefined);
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
    // A PC may have been turned on since the page opened.
    void this.pcOffer.refresh();
  }

  private openPcAccess(): void {
    const tv = this.pcOffer.tv();
    if (tv && this.pcOffer.ready()) this.pcAccess.set({ tv, pcs: this.pcOffer.pcs() });
  }

  /** The PC already shows its code: the tap opens the sheet and, at once, the window of the app. */
  private openPcCode(): void {
    const code = this.phoneAccess.asksCode();
    if (code) this.pcAccess.set({ tv: code.tv, pcs: [code.pc], typing: true });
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
    if (choice === 'network') {
      void this.store.openSettings('WIFI');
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
        else if (choice === 'pc-access') this.openPcAccess();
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
        return this.access.settings();
      case 'pc-access':
        return this.access.control() && this.pcOffer.ready();
      case 'add':
        return this.canAdd() && (this.isGuest() || !this.unconfigured());
    }
  }

  protected openInputs(opener: HTMLElement): void {
    this.inputsOpener.set(opener);
    this.inputsOpen.set(true);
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
