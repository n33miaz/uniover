import { DOCUMENT } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  Injector,
  LOCALE_ID,
  afterNextRender,
  computed,
  effect,
  input,
  inject,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import {
  DirectChannel,
  DirectSignaling,
  PC_RTC_FACTORY,
} from '../../../core/direct/direct-channel';
import { BrowserFileDownload } from '../../../core/download/browser-file-download';
import { NativeShell } from '../../../core/native/native-shell';
import { AccountScope } from '../../../core/session/account-scope';
import { ClientTelemetry } from '../../../core/telemetry/client-telemetry';
import {
  HIDDEN_GRACE_MS,
  QUIET_RETRY_MS,
  RECONNECT_DELAYS_MS,
  RECONNECT_FALLBACK_AFTER,
  RECONNECT_LIMIT_MS,
  ScreenConnectionState,
  type ScreenLink,
  type ScreenPhase,
} from '../data/screen-connection-state';
import { PcPrefs } from '../data/pc-prefs';
import { PcStore } from '../data/pc-store';
import { PcScreenAccess } from '../data/screen-access';
import { ScreenExtension } from '../data/screen-extension';
import { SCREEN_TIPS_CONFIG, screenTips } from '../data/screen-tips';
import { PcScreenTipsSeen } from '../data/screen-tips-seen';
import { PcScreenProbeLease } from '../data/screen-probe-lease';
import { MIN_ZOOM } from '../data/screen-touch';
import { ScreenInput } from '../input/screen-input';
import { PcSwitchAway } from '../input/switch-away';
import { belowVisibleArea } from '../input/viewport-fit';
import { PcLiveKeyboard } from '../ui/live-keyboard';
import { PC_KEYS_DESIGN } from '../ui/pc-bottom-keys-state';
import { PcScreenControls } from '../ui/screen-controls';
import { ScreenTipsSheet } from '../ui/screen-tips-sheet';
import { ScreenPageApproval } from './screen-page-approval';
import { ScreenPageBackground } from './screen-page-background';
import { ScreenPageChrome } from './screen-page-chrome';
import { watchScreenLifecycle } from './screen-page-lifecycle';
import { ScreenPageLink } from './screen-page-link';
import { ScreenPageLoading } from './screen-page-loading';
import { ScreenPageLockedRetry } from './screen-page-locked-retry';
import { ScreenPageNotices } from './screen-page-notices';
import { ScreenPagePicture } from './screen-page-picture';
import { ScreenPageReconnect } from './screen-page-reconnect';
import { ScreenPageSaveFrame, offersFrameSaving } from './screen-page-save-frame';
import { ScreenPageZoomBadge } from './screen-page-zoom-badge';
import { ScreenPageSession } from './screen-page-session';

/** How far (px) from the edges of the image area in sight the place where the person types stays: a line of text. */
const TYPING_SPOT_MARGIN_PX = 24;

/**
 * A tela do PC ao vivo, em "foto ao vivo": pede um JPEG de cada vez ao PC (`s.get`), desenha e só então pede o próximo.
 * Só aparece para o dono ou o convidado com `pc:screen`, com o PC declarando a capacidade (atrás do `pc_screen`). Para de pedir quando a página fica
 * oculta ou é fechada, e fecha a sessão da tela junto.
 */
@Component({
  selector: 'app-pc-screen-page',
  imports: [PcLiveKeyboard, PcScreenControls, ScreenTipsSheet],
  changeDetection: ChangeDetectionStrategy.OnPush,
  // Esc fecha a cobertura em CSS (o recuo do iPhone) e a que ficou só em CSS porque o navegador não entrou na tela cheia
  // dele, como ele mesmo faz quando entrou (o Safari não dá foco ao botão tocado).
  host: {
    '(document:keydown.escape)': 'exitFullscreenOverlay()',
    '[attr.data-typing]': 'typing() ? "" : null',
  },
  templateUrl: './screen.page.html',
  styleUrls: ['../ui/pc-frame.css', './screen.page.css'],
})
export class ScreenPage {
  protected readonly access = inject(PcScreenAccess);
  private readonly direct = inject(DirectChannel);
  private readonly accountId = inject(AccountScope).id;
  private readonly probeLease = inject(PcScreenProbeLease);
  private readonly signaling = inject(DirectSignaling);
  private readonly extension = inject(ScreenExtension);
  private readonly factory = inject(PC_RTC_FACTORY);
  private readonly doc = inject(DOCUMENT);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);
  private readonly prefs = inject(PcPrefs);
  protected readonly store = inject(PcStore);
  private readonly connectionState = new ScreenConnectionState();
  private readonly surface = viewChild<ElementRef<HTMLCanvasElement>>('surface');
  private readonly stage = viewChild<ElementRef<HTMLElement>>('stage');
  private readonly frame = viewChild<ElementRef<HTMLElement>>('frame');
  private get link(): ScreenLink | null {
    return this.connectionState.link;
  }

  protected readonly phase = this.connectionState.phase;
  protected readonly monitors = this.connectionState.monitors;
  protected readonly monitorId = this.connectionState.monitorId;
  private readonly painted = this.connectionState.painted;
  private readonly failure = this.connectionState.failure;
  private readonly autoResume = this.connectionState.autoResume;
  protected readonly reconnecting = this.connectionState.reconnecting;
  private readonly telemetry = inject(ClientTelemetry);
  private readonly download = inject(BrowserFileDownload);
  protected readonly offerSave = offersFrameSaving(
    inject(NativeShell).isNativeShell,
    this.doc.defaultView!,
  );
  protected readonly state = this.connectionState.viewState;
  protected readonly hasFrame = this.connectionState.hasFrame;
  /** O teclado do aparelho está aberto (o campo escondido tem o foco). */
  readonly typing = signal(false);
  /** Draws the frames and tells what the image on show is. */
  private readonly picture = new ScreenPagePicture({
    state: this.connectionState,
    canvas: () => this.surface()?.nativeElement,
    shown: (link) => this.frameShown(link),
  });
  protected readonly ratio = this.picture.ratio;
  protected readonly pointer = this.picture.pointer;
  private readonly keyboard = viewChild(PcLiveKeyboard);
  private readonly shell = viewChild<ElementRef<HTMLElement>>('shell');
  private readonly chrome = new ScreenPageChrome(
    this.doc,
    () => this.shell()?.nativeElement,
    () => this.keyboard(),
  );
  protected readonly fullscreen = this.chrome.fullscreen;
  private readonly screenInput = new ScreenInput({
    access: this.access,
    store: this.store,
    direct: this.direct,
    stage: () => this.stage()?.nativeElement,
    frame: () => this.frame()?.nativeElement,
    hasFrame: () => this.hasFrame(),
    touchReady: () => this.picture.touchReady(),
    painted: () => this.painted(),
    watchRenewal: () => {
      const before = this.link;
      return () => this.linkLife.renewedSince(before);
    },
    switchAway: inject(PcSwitchAway),
  });
  protected readonly mode = this.screenInput.mode;
  /** The touchpad is on over an image: the whole frame shows its colour. */
  readonly padOn = computed(() => this.access.touch() && this.hasFrame() && this.mode() === 'pad');
  protected readonly touchNotice = this.screenInput.notice;
  private readonly frameSaving = new ScreenPageSaveFrame({
    phase: this.phase,
    hasFrame: this.hasFrame,
    canvas: () => this.surface()?.nativeElement,
    notice: this.touchNotice,
    download: (blob, filename) => this.download.save(blob, filename),
  });
  protected readonly viewTransform = this.screenInput.viewTransform;
  /** The screen is the area on show. Hidden (warm), it keeps the session and asks for frames at the slow pace. */
  readonly active = input(true);
  /** Hosted by the module shell: opens by itself, and the bottom keys and the menu replace the in-page buttons. */
  readonly warm = input(false);
  /** The host gives the screen a fixed box (the phone lying sideways): the image fits its width and height, as in full screen. */
  readonly fit = input(false);
  /** The bottom keys are put away: the screen area grows down to the bottom edge (animated, none with reduced motion). */
  readonly grow = input(false);
  protected readonly cornerKeys = inject(PC_KEYS_DESIGN) === 'corner';
  /** With the corner arrow the area always takes the free height: open, the keys only take their own row from it. */
  protected readonly fills = computed(
    () => this.grow() || (this.cornerKeys && this.warm() && this.active() && !this.fit()),
  );
  /** The pause (ms) between two laps of the loading light. */
  readonly sweepGapMs = input(400);
  /** How long (ms) the warm screen waits for the direct channel with the loading light before it explains the wait. */
  readonly openingPatienceMs = input(20_000);
  /** How long (ms) the zoom value stays after the last pinch move. */
  readonly zoomBadgeMs = input(900);
  /** Waits (ms) between the automatic reconnect attempts after a drop (warm); the last value repeats. */
  readonly reconnectDelaysMs = input<readonly number[]>(RECONNECT_DELAYS_MS);
  /** Attempts in a row without a frame after which the page stops and offers the manual reconnect. */
  readonly reconnectFallbackAfter = input(RECONNECT_FALLBACK_AFTER);
  /** How long (ms) "Reconectando" may stay on screen before the state with the button. */
  readonly reconnectLimitMs = input(RECONNECT_LIMIT_MS);
  /** Wait (ms) between the quiet attempts that go on behind that state. */
  readonly quietRetryMs = input(QUIET_RETRY_MS);
  /** How long (ms) a hidden page keeps the session with the frames paused; 0 closes it at once. */
  readonly hiddenGraceMs = input(HIDDEN_GRACE_MS);
  private readonly pinchZoom = new ScreenPageZoomBadge({
    pinchTick: this.screenInput.pinchTick,
    scale: this.screenInput.scale,
    zoomBadgeMs: this.zoomBadgeMs,
    locale: inject(LOCALE_ID),
  });
  protected readonly zoomBadge = this.pinchZoom.text;
  protected monitorLabel(index: number): string {
    return $localize`:@@pc.screen.monitor:Monitor ${index}:index:`;
  }

  protected readonly tipsConfig = inject(SCREEN_TIPS_CONFIG);
  protected readonly tipsOpen = signal(false);
  /** The Mouse/Screen switch keeps its place: the gestures are open, or the image is alone on the display. */
  readonly needsSwitch = computed(() => this.tipsOpen() || this.fullscreen() !== 'off');
  protected readonly tips = computed(() => screenTips(this.mode(), this.access.touch()));
  private readonly tipsSeen = inject(PcScreenTipsSeen);
  private readonly approval = new ScreenPageApproval({
    storeNotice: this.store.notice,
    offerRefusal: this.direct.pcOfferRefusal,
    accountId: this.accountId,
    requestApproval: () => this.store.requestApproval(),
  });
  protected readonly retryingApproval = this.approval.retrying;
  protected readonly directBlock = this.approval.directBlock;
  protected readonly showApprovalRetry = this.approval.showRetry;
  protected readonly canOpen = computed(
    () => this.access.allowed() && this.factory !== null && this.direct.pcSessionId() !== null,
  );
  private readonly notices = new ScreenPageNotices({
    phase: this.phase,
    state: this.state,
    failure: this.failure,
    directBlock: this.directBlock,
    canOpen: this.canOpen,
    openFailure: this.direct.pcOpenFailure,
    autoResume: this.autoResume,
  });
  protected readonly reopenBlock = this.notices.reopenBlock;
  protected readonly idleNotice = this.notices.idleNotice;
  protected readonly notice = this.notices.notice;
  /** Reopens the screen by itself while the PC stays on the Windows secure desktop. */
  private readonly lockedRetry = new ScreenPageLockedRetry({
    autoResume: this.autoResume,
    canOpen: () => this.canOpen(),
    stillLocked: () => !this.link && this.phase() === 'locked',
    reopen: (monitorId) => void this.open(monitorId),
  });
  /** Pauses, closes and reopens the session as the page is hidden, comes back or goes away. */
  private readonly background = new ScreenPageBackground({
    doc: this.doc,
    state: this.connectionState,
    canOpen: this.canOpen,
    graceMs: this.hiddenGraceMs,
    lockedRetry: this.lockedRetry,
    cancelReconnect: () => this.reconnection.cancel(),
    close: (next, keepView) => this.finish(next, keepView),
    reopen: (monitorId) => void this.open(monitorId),
    reconnect: (): boolean => this.access.allowed() && this.reconnection.schedule('direct-lost'),
  });
  /** Opens the screen again after a drop, and quietly once that gave up. */
  private readonly reconnection = new ScreenPageReconnect({
    state: this.connectionState,
    canOpen: this.canOpen,
    visible: this.background.visible,
    leaving: this.background.leaving,
    probing: this.probeLease.probing,
    warm: this.warm,
    delaysMs: this.reconnectDelaysMs,
    fallbackAfter: this.reconnectFallbackAfter,
    limitMs: this.reconnectLimitMs,
    quietRetryMs: this.quietRetryMs,
    reopen: (monitorId) => void this.open(monitorId),
    openBehind: (monitorId) => this.linkLife.openBehind(monitorId),
    giveUp: (cause) => this.linkLife.giveUp(cause),
  });
  protected readonly stillTrying = this.reconnection.stillTrying;
  private readonly loadingLight = new ScreenPageLoading({
    phase: this.phase,
    hasFrame: this.hasFrame,
    autoResume: this.autoResume,
    reopenBlock: this.reopenBlock,
    idleNotice: this.idleNotice,
    canOpen: this.canOpen,
    warm: this.warm,
    sweepGapMs: this.sweepGapMs,
    openingPatienceMs: this.openingPatienceMs,
  });
  protected readonly loading = this.loadingLight.loading;
  protected readonly slowOpen = this.loadingLight.slowOpen;
  protected readonly sweepResting = this.loadingLight.sweepResting;
  protected sweepLap(event: AnimationEvent): void {
    this.loadingLight.sweepLap(event);
  }
  private readonly session = new ScreenPageSession({
    state: this.connectionState,
    signaling: this.signaling,
    current: this.picture.current,
    visible: this.background.visible,
    active: () => this.active(),
    resetView: () => {
      this.settleTouch();
      this.resetZoom();
    },
    paint: (link, frame, view) => this.picture.paint(link, frame, view),
    lost: (link, cause) => this.linkLife.lost(link, cause),
    fail: (link, cause, transport) => this.linkLife.fail(link, cause, transport),
    accepted: (link) => this.linkLife.confirmed(link),
    stopped: () => this.finish('stopped'),
  });
  /** Renews the open session, follows the direct channel under it and decides what each drop means. */
  private readonly linkLife: ScreenPageLink = new ScreenPageLink({
    state: this.connectionState,
    session: this.session,
    reconnection: this.reconnection,
    background: this.background,
    lockedRetry: this.lockedRetry,
    requestExtension: (sessionId, parent) => this.extension.extend(sessionId, parent),
    telemetry: this.telemetry,
    factory: this.factory,
    parentSessionId: this.direct.pcSessionId,
    renewing: this.direct.renewing,
    canOpen: this.canOpen,
    allowed: this.access.allowed,
    touching: () => this.screenInput.touching,
    finish: (next, keepView) => this.finish(next, keepView),
    clearView: (next) => this.clearView(next),
  });
  constructor() {
    watchScreenLifecycle({
      doc: this.doc,
      state: this.connectionState,
      accountId: this.accountId,
      stage: this.stage,
      frame: this.frame,
      warm: this.warm,
      active: this.active,
      canOpen: this.canOpen,
      prefs: this.prefs,
      probeLease: this.probeLease,
      screenInput: this.screenInput,
      approval: this.approval,
      chrome: this.chrome,
      lockedRetry: this.lockedRetry,
      reconnection: this.reconnection,
      background: this.background,
      linkLife: this.linkLife,
      loadingLight: this.loadingLight,
      pinchZoom: this.pinchZoom,
      open: () => void this.open(),
      stop: () => this.stop(),
      close: () => this.finish('idle'),
      hideLayer: () => this.resetHiddenLayer(),
    });
    effect((onCleanup) => {
      if (this.typing() && this.hasFrame())
        onCleanup(untracked(() => this.keepTypingSpotInSight()));
    });
    effect(() => {
      if (!this.zoomed()) untracked(() => this.typingSpot?.zoomEnded());
    });
  }

  private readonly zoomed = computed(() => this.screenInput.scale() > MIN_ZOOM);
  private typingSpot: { zoomEnded(): void } | null = null;

  /**
   * The phone types: the image rises, with its zoom, as much as it takes for the place of the PC cursor (where the person
   * clicked to type) to stay above the phone keyboard and the line with the typed text. The result undoes it.
   */
  private keepTypingSpotInSight(): () => void {
    const win = this.doc.defaultView;
    const image = this.surface()?.nativeElement;
    const frame = this.frame()?.nativeElement;
    const shell = this.shell()?.nativeElement;
    const spot = this.pointer();
    if (!win || !image || !frame || !shell || !spot) return () => undefined;
    const { style } = this.host.nativeElement;
    let lift = 0;
    let over = false;
    /** Where the spot is with the image in its place. */
    const place = () => {
      const { top, height } = image.getBoundingClientRect();
      return top + (height * spot.top) / 100 + lift;
    };
    const area = frame.getBoundingClientRect();
    // Out of sight already: the person moved the image to look at something else.
    if (place() < area.top || place() > area.bottom) return () => undefined;
    const raise = (px: number) => {
      if (px === lift) return;
      lift = px;
      if (px > 0) style.setProperty('--pc-image-lift', `${px}px`);
      else style.removeProperty('--pc-image-lift');
      // The next touch uses the image where it is now.
      this.screenInput.syncStage();
    };
    const measure = () => {
      if (over) return;
      const { top, bottom } = frame.getBoundingClientRect();
      // The room of the typed text comes from the stylesheet, which knows where that line stands.
      const text = Number.parseFloat(win.getComputedStyle(shell).scrollPaddingBottom) || 0;
      const start = Math.max(top, win.visualViewport?.offsetTop ?? 0) + TYPING_SPOT_MARGIN_PX;
      const end =
        Math.min(bottom, win.innerHeight - belowVisibleArea(win)) - text - TYPING_SPOT_MARGIN_PX;
      raise(Math.max(0, Math.round(place() - Math.max(start, end))));
    };
    const sizes = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null;
    sizes?.observe(frame);
    this.typingSpot = {
      // The height was for the enlarged image: the small one rests in its place and is measured there, once drawn.
      zoomEnded: () => {
        raise(0);
        if (!this.screenInput.touching) this.resetZoom();
        afterNextRender(measure, { injector: this.injector });
      },
    };
    const viewport = win.visualViewport;
    win.addEventListener('resize', measure);
    viewport?.addEventListener('resize', measure);
    viewport?.addEventListener('scroll', measure);
    return () => {
      over = true;
      this.typingSpot = null;
      sizes?.disconnect();
      win.removeEventListener('resize', measure);
      viewport?.removeEventListener('resize', measure);
      viewport?.removeEventListener('scroll', measure);
      raise(0);
    };
  }

  /** O botão do teclado abre e fecha o teclado do aparelho; o foco tem de nascer neste toque (regra do iOS). */
  toggleKeyboard(): void {
    this.chrome.toggleKeyboard();
  }

  /** Começo de um toque nos controles: a perda de foco que vem junto não é o sistema fechando o teclado. */
  holdKeyboard(): void {
    this.chrome.holdKeyboard();
  }

  /** Tocar num controle tira o foco do campo: no modo teclado ele volta (o teclado do aparelho não fecha). */
  protected keepKeyboard(): void {
    this.chrome.keepKeyboard();
  }

  /**
   * Entra ou sai da tela cheia. Só muda a moldura: a sessão, o monitor selecionado, o zoom e a aprovação seguem como estão (o
   * palco muda de tamanho e o observador de tamanho ajusta o deslocamento, como ao girar o aparelho).
   */
  toggleFullscreen(): void {
    this.chrome.toggleFullscreen();
  }

  /**
   * Whether the manual reconnect is offered: the direct channel is up and no approval is pending. Warm, the page reconnects
   * by itself, so it is only the fallback once the automatic attempts gave up (or a drop that is never retried).
   */
  readonly canReconnect = computed(
    () =>
      this.canOpen() &&
      (!this.warm() ||
        (!this.reconnecting() && this.phase() !== 'live' && this.phase() !== 'connecting')),
  );

  /**
   * Closes the screen session and opens a new one on the same monitor, without leaving the tab: the way out of an image
   * that stopped coming or a session that failed, instead of going to the Mouse and back.
   */
  reconnect(): void {
    if (!this.canOpen()) return;
    const monitor = this.monitorId();
    this.stop();
    void this.open(monitor);
  }

  /** Esc: fecha a cobertura em CSS, ou a que ficou só em CSS porque o navegador aceitou o pedido e não entrou. */
  protected exitFullscreenOverlay(): void {
    this.chrome.exitFullscreenOverlay();
  }

  /**
   * The module shell hides the screen layer (`display:none`) instead of destroying it. Everything in it that is modal or
   * full screen ends here, or it would keep blocking the page behind it: a pending tap or drag, the gestures sheet (a
   * modal dialog) and the full screen (API or CSS). The quick tour is already gated by `active()` in the template.
   */
  private resetHiddenLayer(): void {
    this.screenInput.settleTouch();
    this.tipsOpen.set(false);
    this.leaveFullscreen();
  }

  private leaveFullscreen(): void {
    this.chrome.leaveFullscreen();
  }

  protected stop(): void {
    this.background.forgetResume();
    this.lockedRetry.cancel();
    this.reconnection.cancel();
    this.finish('idle');
  }

  protected retryApproval(): Promise<void> {
    return this.approval.retry();
  }

  protected async open(preferredMonitorId: number | null = null): Promise<void> {
    const parentSessionId = this.direct.pcSessionId();
    if (this.link || !this.factory || !this.canOpen() || !parentSessionId) return;
    if (this.probeLease.probing()) return;
    // A manual open starts over; an automatic one keeps its count (see `ScreenPageLockedRetry`).
    if (this.lockedRetry.scheduled) this.lockedRetry.cancel();
    this.linkLife.stopTrying();
    await this.session.open(this.factory, parentSessionId, preferredMonitorId);
  }

  /** The button: with the channel away it asks for the channel now, and the screen opens when it is up. */
  protected openByHand(): void {
    if (this.canOpen() || !this.stillTrying()) {
      void this.open();
      return;
    }
    this.linkLife.stopTrying();
    this.failure.set(null);
    this.phase.set('idle');
    this.direct.retryNow();
  }

  protected toggleMode(): void {
    this.screenInput.toggleMode();
  }

  openTips(): void {
    if (!this.tipsConfig.enabled) return;
    this.tipsSeen.markSeen();
    this.tipsOpen.set(true);
  }

  private resetZoom(): void {
    this.screenInput.resetZoom();
  }

  protected onDown(event: PointerEvent): void {
    this.screenInput.onDown(event);
  }

  protected onMove(event: PointerEvent): void {
    this.screenInput.onMove(event);
  }

  protected onUp(event: PointerEvent): void {
    this.screenInput.onUp(event);
  }

  protected onCancel(): void {
    this.screenInput.onCancel();
  }

  private settleTouch(): void {
    this.screenInput.settleTouch();
  }

  protected selectMonitor(id: number): void {
    const link = this.link;
    if (!link || id === this.monitorId() || !this.monitors().some((item) => item.id === id)) return;
    this.settleTouch();
    this.resetZoom();
    this.monitorId.set(id);
    link.loop.restart();
  }

  protected saveImage(): void {
    this.frameSaving.save();
  }

  /** A frame of the session in use is on show: what waited for it ends, and the next one is asked. */
  private frameShown(link: ScreenLink): void {
    if (this.state() === 'locked') this.state.set('ok');
    // The first real frame after a reopen means the normal desktop is back.
    this.lockedRetry.cancel();
    // A frame from the new session: the reconnect is over and the next drop starts counting again.
    if (this.reconnection.underway) this.reconnection.cancel();
    this.linkLife.stopTrying();
    this.session.closeRetired();
    link.loop.answered(!this.active());
  }

  /**
   * Closes the screen session and moves to `next`. With `keepView` the last frame, the monitor list and the zoom stay on
   * screen for the session that replaces it (renewal, reconnect, back from the background).
   */
  private finish(next: ScreenPhase, keepView = false): void {
    const preferredMonitorId = this.monitorId();
    if (next !== 'locked' && next !== 'connecting') this.lockedRetry.cancel();
    if (next !== 'connecting' && next !== 'paused') this.reconnection.cancel();
    this.linkLife.stopTrying();
    const link = this.link;
    if (!link) {
      if (next === 'idle' && this.phase() !== 'failed') this.clearView('idle');
      return;
    }
    this.session.close(link);
    if (keepView) this.phase.set(next);
    else this.clearView(next);
    if (next === 'locked') this.lockedRetry.start(preferredMonitorId);
  }

  /** Takes the last frame, the monitor list, the zoom and any pending touch off the screen and moves to `next`. */
  private clearView(next: ScreenPhase): void {
    this.settleTouch();
    this.resetZoom();
    this.touchNotice.set(null);
    this.picture.clear();
    this.phase.set(next);
  }
}
