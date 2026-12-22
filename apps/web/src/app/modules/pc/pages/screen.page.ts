import { DOCUMENT, NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  LOCALE_ID,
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
  DirectOfferRefusal,
  DirectSignaling,
  PC_RTC_FACTORY,
  gatherDirectIce,
} from '../../../core/direct/direct-channel';
import { registerUnsavedWork } from '../../../core/pwa/unsaved-work';
import { AccountScope } from '../../../core/session/account-scope';
import { ClientTelemetry, TelemetryTransport } from '../../../core/telemetry/client-telemetry';
import {
  HIDDEN_GRACE_MS,
  LOCKED_RETRY_DELAYS_MS,
  LOCKED_RETRY_LIMIT_MS,
  MAX_WIDTH,
  MIN_WIDTH,
  RECONNECT_DELAYS_MS,
  RECONNECT_FALLBACK_AFTER,
  RENEW_MS,
  START_TIMEOUT_MS,
  ScreenConnectionState,
  type ScreenFrameView,
  type ScreenLink,
  type ScreenPhase,
} from '../data/screen-connection-state';
import { PcStore } from '../data/pc-store';
import { PcScreenAccess } from '../data/screen-access';
import {
  ScreenFailureCause,
  offerFailureCause,
  retryableScreenFailure,
  screenFailureCode,
} from '../data/screen-failure';
import {
  ScreenFrameLoop,
  ScreenViewerFrameAssembler,
  parseViewerMessage,
  type ScreenViewerFrame,
} from '../data/screen-viewer';
import { SCREEN_TIPS_CONFIG, screenTips } from '../data/screen-tips';
import { PcScreenTipsSeen } from '../data/screen-tips-seen';
import { PcScreenProbeLease } from '../data/screen-probe-lease';
import { ScreenInput } from '../input/screen-input';
import { PcLiveKeyboard } from '../ui/live-keyboard';
import { PcScreenControls } from '../ui/screen-controls';
import { ScreenTipsSheet } from '../ui/screen-tips-sheet';
import { ScreenPageChrome } from './screen-page-chrome';
import { ScreenPageNotices } from './screen-page-notices';
import {
  arrangementChanged,
  chooseMonitor,
  closingPhase,
  expectedFrameSize,
} from './screen-page-helpers';

/**
 * A tela do PC ao vivo, em "foto ao vivo": pede um JPEG de cada vez ao PC (`s.get`), desenha e só então pede o próximo.
 * Só aparece para o dono ou o convidado com `pc:screen`, com o PC declarando a capacidade (atrás do `pc_screen`). Para de pedir quando a página fica
 * oculta ou é fechada, e fecha a sessão da tela junto.
 */
@Component({
  selector: 'app-pc-screen-page',
  imports: [NgTemplateOutlet, PcLiveKeyboard, PcScreenControls, ScreenTipsSheet],
  changeDetection: ChangeDetectionStrategy.OnPush,
  // Esc fecha a cobertura em CSS (o recuo do iPhone) e a que ficou só em CSS porque o navegador não entrou na tela cheia
  // dele, como ele mesmo faz quando entrou (o Safari não dá foco ao botão tocado).
  host: { '(document:keydown.escape)': 'exitFullscreenOverlay()' },
  template: `
    @if (!access.allowed()) {
      @if (!access.accountCanView()) {
        <p class="note" i18n="@@pc.screen.permission-needed">
          A visualização da tela não foi liberada para esta conta neste PC.
        </p>
      } @else {
        <p class="note" i18n="@@pc.screen.unavailable">A tela do PC não está disponível aqui.</p>
      }
    } @else {
      <!-- O que entra na tela cheia: os controles, a imagem, os avisos e o campo escondido do teclado (o que fica fora do
           elemento em tela cheia não aparece, e o teclado não abriria). -->
      <div
        #shell
        class="shell"
        [class.full]="fullscreen() !== 'off'"
        [class.fit]="fit()"
        [class.pseudo]="fullscreen() === 'css'"
        [class.grow]="grow()"
      >
        <!-- Also while the first image is on its way (disabled): the screen area keeps its place when it arrives. -->
        @if (access.touch() && (hasFrame() || loading())) {
          <div
            class="tools"
            role="group"
            aria-label="Toque na tela"
            i18n-aria-label="@@pc.screen.touch"
            (pointerdown)="holdKeyboard()"
          >
            <button
              type="button"
              [attr.aria-pressed]="mode() === 'pad'"
              [disabled]="!hasFrame()"
              (click)="toggleMode(); keepKeyboard()"
            >
              @if (mode() === 'direct') {
                <span i18n="@@pc.screen.mode.direct">Toque direto</span>
              } @else {
                <span i18n="@@pc.screen.mode.pad">Touchpad</span>
              }
            </button>
            @if (mode() === 'direct') {
              <button
                type="button"
                [attr.aria-pressed]="scrolling()"
                [disabled]="!hasFrame()"
                (click)="toggleScroll(); keepKeyboard()"
              >
                <span i18n="@@pc.screen.scroll">Rolar</span>
              </button>
            }
            @if (viewChanged()) {
              <button type="button" (click)="resetZoom(); keepKeyboard()">
                <span i18n="@@pc.screen.zoom.reset">Zoom 1x</span>
              </button>
            }
          </div>
        }
        @if ((hasFrame() && !warm()) || fullscreen() !== 'off') {
          <app-pc-screen-controls
            [hasFrame]="hasFrame()"
            [canSend]="store.canSend()"
            [typing]="typing()"
            [fullscreen]="fullscreen()"
            (holdKeyboard)="holdKeyboard()"
            (keepKeyboard)="keepKeyboard()"
            (toggleKeyboard)="toggleKeyboard()"
            (toggleFullscreen)="toggleFullscreen()"
          />
        }
        <!-- The window the image moves in: black around it, and a touch there moves the image instead of going to the PC. -->
        <div
          #frame
          class="frame"
          [class.live]="hasFrame()"
          [class.touch]="access.touch() && hasFrame()"
          [style.--ratio]="ratio()"
          (pointerdown)="onDown($event)"
          (pointermove)="onMove($event)"
          (pointerup)="onUp($event)"
          (pointercancel)="onCancel()"
        >
          @if (loading()) {
            <!-- The TV ring's light (shared border sweep) laps the border of the screen area until the first image. -->
            <div class="loading" role="status">
              <span class="edge" aria-hidden="true"
                ><span
                  class="ui-sweep sweep-still"
                  [class.sweep]="!sweepResting()"
                  (animationend)="sweepLap($event)"
                ></span
              ></span>
              <span class="loading-text" i18n="@@pc.screen.loading">Abrindo a tela do PC</span>
              @if (monitors().length > 1 && !hasFrame()) {
                <ng-container [ngTemplateOutlet]="monitorDots" />
              }
            </div>
          }
          <div #stage class="stage" [hidden]="!hasFrame()">
            <div class="view" [style.transform]="viewTransform()">
              <canvas
                #surface
                width="1"
                height="1"
                aria-label="Tela do PC"
                i18n-aria-label="@@pc.screen.canvas"
              ></canvas>
              @if (pointer(); as spot) {
                <svg
                  class="cursor"
                  viewBox="0 0 24 24"
                  aria-hidden="true"
                  [style.left.%]="spot.left"
                  [style.top.%]="spot.top"
                >
                  <path [attr.d]="'M5 3l14 8-6 2-3 6z'" />
                </svg>
              }
            </div>
            @if (zoomBadge(); as zoom) {
              <!-- The zoom value, at the top centre of the image only while the fingers pinch. -->
              <span class="zoom-badge" aria-hidden="true">{{ zoom }}</span>
            }
            @if (reconnecting()) {
              <!-- The last frame stays; this small status says a new session is on its way. Touch waits for it. -->
              <span class="reconnecting" role="status" i18n="@@pc.screen.reconnecting"
                >Reconectando</span
              >
            }
            @if (monitors().length > 1 && hasFrame()) {
              <ng-container [ngTemplateOutlet]="monitorDots" />
            }
          </div>
        </div>
        <!-- The other monitors: numbered dots in the bottom right corner of the image, or of the loading box before it. -->
        <ng-template #monitorDots>
          <div
            class="monitors"
            role="group"
            aria-label="Monitores"
            i18n-aria-label="@@pc.screen.monitors"
            (pointerdown)="holdKeyboard(); $event.stopPropagation()"
          >
            @for (item of monitors(); track item.id; let index = $index) {
              <button
                type="button"
                [attr.aria-pressed]="item.id === monitorId()"
                [attr.aria-label]="monitorLabel(index + 1)"
                (click)="selectMonitor(item.id); keepKeyboard()"
              >
                {{ index + 1 }}
              </button>
            }
          </div>
        </ng-template>
        @if (notice(); as text) {
          <p class="note notice" role="status">{{ text }}</p>
        }
        @if (touchNotice(); as text) {
          <p class="note notice" role="status">{{ text }}</p>
        }
        <!-- O aviso de falha do módulo (uma tecla que não chegou, o PC que caiu) fica fora da tela cheia: aqui ele aparece. -->
        @if (fullscreen() !== 'off' && store.notice(); as failure) {
          <p class="note notice fullscreen-notice" role="alert">{{ failure.message }}</p>
        }
        @if (idleNotice(); as text) {
          <p
            class="note"
            [class.notice]="directBlock() === 'device-denied' || directBlock() === 'forbidden'"
            role="status"
          >
            {{ text }}
          </p>
        }
        @if (slowOpen()) {
          <p class="note slow-open" role="status" i18n="@@pc.screen.slow-open">
            A tela do PC está demorando para abrir. Confira se o PC está ligado; a página continua
            tentando.
          </p>
        }
        @if (showApprovalRetry() && (idleNotice() || reopenBlock())) {
          <button
            type="button"
            class="secondary ui-btn retry"
            [disabled]="retryingApproval()"
            (click)="retryApproval()"
          >
            <span i18n="@@pc.screen.approval-retry">Tentar de Novo</span>
          </button>
        }
        @if (phase() === 'live' || phase() === 'connecting') {
          @if (!warm()) {
            <button type="button" class="action" (click)="stop()" i18n="@@pc.screen.stop">
              Parar
            </button>
          }
        } @else if (!loading()) {
          <button
            type="button"
            class="action"
            [disabled]="!canOpen()"
            (click)="open()"
            i18n="@@pc.screen.open"
          >
            Ver a tela
          </button>
        }
        @if (tipsOpen()) {
          <app-pc-screen-tips-sheet [tips]="tips()" (closed)="tipsOpen.set(false)" />
        }
        <!-- O mesmo campo do Mouse: o que se digita vai ao PC na hora e nada fica guardado. Aqui não há eco: o texto aparece na
           própria imagem do PC. -->
        <app-pc-live-keyboard
          [disabled]="!store.canSend()"
          (typing)="typing.set($event)"
          (failed)="touchNotice.set($event)"
        />
      </div>
    }
  `,
  styleUrl: './screen.page.css',
})
export class ScreenPage {
  protected readonly access = inject(PcScreenAccess);
  private readonly direct = inject(DirectChannel);
  private readonly accountId = inject(AccountScope).id;
  private readonly probeLease = inject(PcScreenProbeLease);
  private readonly signaling = inject(DirectSignaling);
  private readonly factory = inject(PC_RTC_FACTORY);
  private readonly doc = inject(DOCUMENT);
  protected readonly store = inject(PcStore);
  private readonly connectionState = new ScreenConnectionState();
  private readonly surface = viewChild<ElementRef<HTMLCanvasElement>>('surface');
  private readonly stage = viewChild<ElementRef<HTMLElement>>('stage');
  private readonly frame = viewChild<ElementRef<HTMLElement>>('frame');
  private get link(): ScreenLink | null {
    return this.connectionState.link;
  }
  private set link(link: ScreenLink | null) {
    this.connectionState.link = link;
  }

  protected readonly phase = this.connectionState.phase;
  protected readonly monitors = this.connectionState.monitors;
  protected readonly monitorId = this.connectionState.monitorId;
  private readonly layout = this.connectionState.layout;
  private readonly painted = this.connectionState.painted;
  private readonly failure = this.connectionState.failure;
  private readonly autoResume = this.connectionState.autoResume;
  protected readonly reconnecting = this.connectionState.reconnecting;
  /** Automatic reconnect after a drop: attempts in a row without a frame and the pending wait. */
  private reconnectAttempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  /** The wait between two attempts is over: the next one opens as soon as the channel is up and the page is visible. */
  private readonly reconnectDue = signal(false);
  /** The page is on show (`visibilitychange`). */
  private readonly visible = signal(true);
  /** Closes the paused session when the page stays hidden longer than `hiddenGraceMs`. */
  private hiddenTimer: ReturnType<typeof setTimeout> | undefined;
  /** Monitor on show when the PC locked: a retry cancelled or given up takes it along. */
  private lockedMonitorId: number | null = null;
  /** Pending automatic reopen after `locked`: the monitor to ask for, how many attempts and how long they waited. */
  private lockedRetry: {
    monitorId: number | null;
    attempt: number;
    waited: number;
    timer?: ReturnType<typeof setTimeout>;
  } | null = null;
  private readonly telemetry = inject(ClientTelemetry);
  protected readonly cursor = this.connectionState.cursor;
  protected readonly state = this.connectionState.viewState;
  protected readonly hasFrame = this.connectionState.hasFrame;
  /** O teclado do aparelho está aberto (o campo escondido tem o foco). */
  protected readonly typing = signal(false);
  /** A proporção do quadro pintado: em tela cheia, o palco a segue para a imagem não distorcer. */
  protected readonly ratio = signal(16 / 9);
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
    touchReady: () => this.touchReady(),
    painted: () => this.painted(),
  });
  protected readonly mode = this.screenInput.mode;
  protected readonly scrolling = this.screenInput.scrolling;
  protected readonly touchNotice = this.screenInput.notice;
  protected readonly viewChanged = this.screenInput.changed;
  protected readonly viewTransform = this.screenInput.viewTransform;
  /** The screen is the area on show. Hidden (warm), it keeps the session and asks for frames at the slow pace. */
  readonly active = input(true);
  /** Hosted by the module shell: opens by itself, and the bottom keys and the menu replace the in-page buttons. */
  readonly warm = input(false);
  /** The host gives the screen a fixed box (the phone lying sideways): the image fits its width and height, as in full screen. */
  readonly fit = input(false);
  /** The bottom keys are put away: the screen area grows down to the bottom edge (animated, none with reduced motion). */
  readonly grow = input(false);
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
  /** How long (ms) a hidden page keeps the session with the frames paused; 0 closes it at once. */
  readonly hiddenGraceMs = input(HIDDEN_GRACE_MS);
  /** Between two laps the light's class comes off for `sweepGapMs`, so the next lap starts again. */
  protected readonly sweepResting = signal(false);
  private sweepTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly zoomShown = signal(false);
  private zoomTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly zoomFormat = new Intl.NumberFormat(inject(LOCALE_ID), {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  });
  protected readonly zoomBadge = computed(() =>
    this.zoomShown() ? `${this.zoomFormat.format(this.screenInput.scale())}x` : null,
  );
  protected monitorLabel(index: number): string {
    return $localize`:@@pc.screen.monitor:Monitor ${index}:index:`;
  }

  /** One lap of the loading light ended: rest a moment and, if the image is still on its way, lap again. */
  protected sweepLap(event: AnimationEvent): void {
    if (event.target !== event.currentTarget || !event.animationName.endsWith('ring-sweep-out'))
      return;
    this.sweepResting.set(true);
    if (this.sweepTimer !== null) clearTimeout(this.sweepTimer);
    this.sweepTimer = setTimeout(() => {
      this.sweepTimer = null;
      this.sweepResting.set(false);
    }, this.sweepGapMs());
  }
  /** The loading light: opening, reopening after a lock, or (warm) waiting for the direct channel. */
  protected readonly loading = computed(() => {
    // A frame on show stays while a new session replaces the old one (renewal or reconnect): no light over it.
    if (this.hasFrame()) return false;
    const phase = this.phase();
    // A reopen that waits for the person (approve this phone) shows the reason and the button, not the light.
    if (this.reopenBlock() !== null) return false;
    // The monitor list marks the session live, but the image is only there with the first frame.
    if (phase === 'connecting' || this.autoResume() || phase === 'live') return true;
    return this.waitingDirect() && !this.waitedLong();
  });
  /** Warm, with nothing to tell yet: the page waits for the direct channel of the PC to come up and keeps trying. */
  private readonly waitingDirect = computed(
    () =>
      this.warm() &&
      this.phase() === 'idle' &&
      !this.canOpen() &&
      this.idleNotice() === null &&
      this.reopenBlock() === null,
  );
  /** The wait above went past `openingPatienceMs`: the light stops and the page says the screen is slow to open. */
  private readonly waitedLong = signal(false);
  protected readonly slowOpen = computed(() => this.waitingDirect() && this.waitedLong());
  protected readonly tipsConfig = inject(SCREEN_TIPS_CONFIG);
  /** The page went to the background with the screen open: it reopens when it is back and the channel is ready. */
  private readonly resumePending = signal(false);
  /** The document is going away (`pagehide`): the warm screen must not open a session that would outlive it. */
  private readonly leaving = signal(false);
  protected readonly tipsOpen = signal(false);
  protected readonly tips = computed(() => screenTips(this.mode(), this.access.touch()));
  private readonly tipsSeen = inject(PcScreenTipsSeen);
  protected readonly retryingApproval = signal(false);
  protected readonly directBlock = computed<DirectOfferRefusal | null>(() => {
    const storeKind = this.store.notice()?.kind;
    const offerKind = this.direct.pcOfferRefusal();
    if (offerKind === 'forbidden') return offerKind;
    if (
      storeKind === 'device-denied' ||
      storeKind === 'device-pending' ||
      storeKind === 'device-unknown'
    ) {
      return storeKind;
    }
    return offerKind;
  });
  /** A casca (`PcPage`) já mostra o botão "Tentar de Novo" quando `store.notice()` está pendente; aqui evita duplicar. */
  protected readonly showApprovalRetry = computed(() => {
    const block = this.directBlock();
    if (block !== 'device-pending' && block !== 'device-unknown') return false;
    const kind = this.store.notice()?.kind;
    return kind !== 'device-pending' && kind !== 'device-unknown';
  });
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
  protected readonly current = computed(
    () => this.monitors().find((item) => item.id === this.monitorId()) ?? null,
  );
  /**
   * O toque direto só vale quando o quadro na tela é o do monitor selecionado, no arranjo do último `s.mon`: logo depois de trocar
   * de monitor (ou de o arranjo mudar) a imagem ainda é a anterior, e um toque nela cairia no lugar errado. Um quadro antigo que
   * chegue depois da troca é do pedido antigo e não reabilita.
   */
  private readonly touchReady = computed(() => {
    const painted = this.painted();
    const monitor = this.current();
    const layout = this.layout();
    return (
      !this.reconnecting() &&
      painted !== null &&
      monitor !== null &&
      layout !== null &&
      painted.layout === layout &&
      painted.monitor.id === monitor.id &&
      painted.monitor.width === monitor.width &&
      painted.monitor.height === monitor.height
    );
  });
  /** A posição do cursor em porcentagem da imagem. */
  protected readonly pointer = computed(() => {
    const monitor = this.current();
    const cursor = this.cursor();
    if (!monitor || !cursor) return null;
    const originX = monitor.x ?? 0;
    const originY = monitor.y ?? 0;
    const relX = cursor.x - originX;
    const relY = cursor.y - originY;
    if (relX < 0 || relX >= monitor.width || relY < 0 || relY >= monitor.height) {
      return null;
    }
    const clamp = (value: number) => Math.min(100, Math.max(0, value));
    return {
      left: clamp((relX / monitor.width) * 100),
      top: clamp((relY / monitor.height) * 100),
    };
  });
  constructor() {
    // The picture on show is a session in use: an app update waits until it stops (hiding the page pauses it).
    registerUnsavedWork(() => this.phase() === 'live' && this.hasFrame(), 'live');
    let account = this.accountId();
    effect(() => {
      const current = this.accountId();
      if (current === account) return;
      account = current;
      untracked(() => {
        this.cancelLockedRetry();
        this.cancelReconnect();
        this.finish('idle');
        this.leaveFullscreen();
        this.phase.set('idle');
        this.state.set('ok');
        this.failure.set(null);
        this.touchNotice.set(null);
        this.retryingApproval.set(false);
      });
    });
    // O palco ou a moldura muda de tamanho (girar o aparelho, a barra do navegador, as teclas de baixo): o zoom e o
    // deslocamento são ajustados e aplicados já, para o toque seguinte usar a mesma transformação da imagem na tela.
    effect((onCleanup) => {
      const stage = this.stage()?.nativeElement;
      const frame = this.frame()?.nativeElement;
      if (!stage || !frame || typeof ResizeObserver !== 'function') return;
      const observer = new ResizeObserver(() => this.screenInput.syncStage());
      observer.observe(stage);
      observer.observe(frame);
      onCleanup(() => observer.disconnect());
    });
    effect(() => {
      // Perdeu a permissão, o dono ou o canal direto do PC: a tela fecha.
      // Os sinais são lidos antes de `link` (que não é sinal) para o efeito sempre registrar a dependência.
      const open = this.canOpen();
      const parent = this.direct.pcSessionId();
      const link = this.link;
      if (link && (!open || parent !== link.parentSessionId)) {
        untracked(() => this.fail(link, this.unavailableCause()));
      }
    });
    // The PC keeps one screen session per phone: while the owner's latency probe holds it, this one closes on its own terms
    // (instead of being replaced on the PC and showing a failure) and, warm, opens again when the probe ends.
    effect(() => {
      if (this.probeLease.probing()) untracked(() => this.stop());
    });
    // Warm: the screen opens as soon as it can, without "Ver a tela" (a failure or a stop on the PC waits for the button).
    effect(() => {
      if (
        this.warm() &&
        this.canOpen() &&
        this.phase() === 'idle' &&
        !this.probeLease.probing() &&
        !this.leaving()
      )
        untracked(() => void this.open());
    });
    // The wait after a drop is over: the next attempt opens once the direct channel is up and the page is on show (a parent
    // channel that dropped too comes back first, with a new session id).
    effect(() => {
      if (
        this.reconnectDue() &&
        this.canOpen() &&
        this.visible() &&
        !this.probeLease.probing() &&
        !this.leaving()
      )
        untracked(() => {
          this.reconnectDue.set(false);
          if (this.link || !this.reconnecting()) return;
          this.reconnectAttempt += 1;
          void this.open(this.monitorId());
        });
    });
    // Back from the background while the direct channel was still reconnecting: reopen as soon as it is ready.
    effect(() => {
      if (this.resumePending() && this.canOpen() && this.doc.visibilityState !== 'hidden')
        untracked(() => this.resumeNow());
    });
    // Shown again: the next frame is asked now instead of at the slow pace.
    effect(() => {
      if (this.active()) untracked(() => this.link?.loop.restart());
      // Left the screen: the layer is only hidden, so whatever would still block or cover the page goes away now.
      else untracked(() => this.resetHiddenLayer());
    });
    // Warm and waiting for the direct channel: after `openingPatienceMs` the light gives way to a plain explanation.
    effect((onCleanup) => {
      if (!this.waitingDirect()) return;
      const timer = setTimeout(() => this.waitedLong.set(true), this.openingPatienceMs());
      onCleanup(() => {
        clearTimeout(timer);
        this.waitedLong.set(false);
      });
    });
    const visibility = () => {
      const hidden = this.doc.visibilityState === 'hidden';
      this.visible.set(!hidden);
      if (hidden) {
        // Nothing reopens in the background: a locked PC is checked again when the page comes back.
        this.cancelLockedRetry();
        // A short trip away (another app, the notification shade) keeps the session with the frames paused; only a long
        // one closes it, keeping the last frame for the return.
        this.link?.loop.stop();
        clearTimeout(this.hiddenTimer);
        const grace = this.hiddenGraceMs();
        if (grace > 0 && this.link !== null) {
          this.hiddenTimer = setTimeout(() => this.pauseHidden(), grace);
        } else {
          this.pauseHidden();
        }
      } else if (this.link !== null) {
        clearTimeout(this.hiddenTimer);
        if (this.phase() === 'live') this.link.loop.start();
      } else if (this.resumePending()) {
        // The reopen waits in `resumePending` until the direct channel is ready (see the effect above).
        if (this.canOpen()) this.resumeNow();
      } else if (this.phase() === 'locked') {
        // A new round, even after the previous one gave up.
        this.scheduleLockedRetry(this.lockedMonitorId);
      }
    };
    const hide = () => {
      this.resumePending.set(false);
      this.cancelLockedRetry();
      this.cancelReconnect();
      clearTimeout(this.hiddenTimer);
      this.finish('idle');
    };
    // Esc, o voltar do Android ou o próprio navegador encerram a tela cheia da API: o botão acompanha.
    const fullscreenChange = () => this.chrome.syncFullscreenChange();
    this.doc.addEventListener('visibilitychange', visibility);
    this.doc.addEventListener('fullscreenchange', fullscreenChange);
    this.doc.addEventListener('webkitfullscreenchange', fullscreenChange);
    const pageHide = () => {
      this.leaving.set(true);
      hide();
    };
    // Back from the back-forward cache: the warm screen opens again.
    const pageShow = () => this.leaving.set(false);
    this.doc.defaultView?.addEventListener('pagehide', pageHide);
    this.doc.defaultView?.addEventListener('pageshow', pageShow);
    // Each pinch move shows the zoom value; it goes away by itself `zoomBadgeMs` after the last one.
    effect(() => {
      if (this.screenInput.pinchTick() === 0) return;
      untracked(() => {
        this.zoomShown.set(true);
        if (this.zoomTimer !== null) clearTimeout(this.zoomTimer);
        this.zoomTimer = setTimeout(() => {
          this.zoomTimer = null;
          this.zoomShown.set(false);
        }, this.zoomBadgeMs());
      });
    });
    inject(DestroyRef).onDestroy(() => {
      if (this.sweepTimer !== null) clearTimeout(this.sweepTimer);
      if (this.zoomTimer !== null) clearTimeout(this.zoomTimer);
      this.doc.removeEventListener('visibilitychange', visibility);
      this.doc.removeEventListener('fullscreenchange', fullscreenChange);
      this.doc.removeEventListener('webkitfullscreenchange', fullscreenChange);
      this.doc.defaultView?.removeEventListener('pagehide', pageHide);
      this.doc.defaultView?.removeEventListener('pageshow', pageShow);
      // Sair da página encerra a tela cheia (a da API ficaria presa a um elemento que deixou de existir).
      this.leaveFullscreen();
      hide();
    });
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

  private resumeNow(): void {
    this.resumePending.set(false);
    if (this.phase() === 'paused') void this.open(this.monitorId());
  }

  /** The page stayed hidden: the session closes, the last frame stays, and the return opens a new one. */
  private pauseHidden(): void {
    this.hiddenTimer = undefined;
    const resume = this.link !== null || this.reconnecting();
    this.cancelReconnect();
    if (this.link !== null) this.finish('paused', true);
    else if (resume) this.phase.set('paused');
    this.resumePending.set(resume);
  }

  protected stop(): void {
    this.resumePending.set(false);
    this.cancelLockedRetry();
    this.cancelReconnect();
    this.finish('idle');
  }

  protected async retryApproval(): Promise<void> {
    if (this.retryingApproval()) return;
    const account = this.accountId();
    this.retryingApproval.set(true);
    try {
      await this.store.requestApproval();
    } finally {
      if (this.accountId() === account) this.retryingApproval.set(false);
    }
  }

  protected async open(preferredMonitorId: number | null = null): Promise<void> {
    const parentSessionId = this.direct.pcSessionId();
    if (this.link || !this.factory || !this.canOpen() || !parentSessionId) return;
    if (this.probeLease.probing()) return;
    // A manual open starts over; an automatic one keeps its count (see `scheduleLockedRetry`).
    if (this.lockedRetry?.timer !== undefined) this.cancelLockedRetry();
    this.phase.set('connecting');
    this.state.set('ok');
    this.failure.set(null);
    let step: ScreenFailureCause = 'setup';
    let offering = false;
    let link: ScreenLink | null = null;
    let connection: RTCPeerConnection | null = null;
    try {
      connection = this.factory();
      const channel = connection.createDataChannel('screen', { ordered: true });
      channel.binaryType = 'arraybuffer';
      const active: ScreenLink = {
        connection,
        channel,
        assembler: new ScreenViewerFrameAssembler(),
        loop: new ScreenFrameLoop({
          send: (text) => {
            try {
              channel.send(text);
            } catch (error) {
              this.lost(active, 'request-send');
              throw error;
            }
          },
          view: () => {
            const monitor = this.current();
            if (!monitor) return null;
            const width = Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, monitor.width));
            active.requested = { view: { monitor, layout: this.layout() }, width };
            return { monitor: monitor.id, width };
          },
          onTimeout: () => this.lost(active, 'frame-timeout'),
        }),
        parentSessionId,
        sessionId: null,
        painting: false,
      };
      link = active;
      this.link = active;
      this.monitorId.set(preferredMonitorId);
      this.listen(active);
      step = 'local-offer';
      await connection.setLocalDescription(await connection.createOffer());
      await gatherDirectIce(connection);
      if (this.link !== active) return;
      const sdp = connection.localDescription?.sdp;
      if (!sdp) throw new Error('oferta ausente');
      // Da falha do pedido só o tipo estável é lido: nada do corpo, da oferta ou do token vai para a tela ou o registro.
      offering = true;
      const answer = await this.signaling.offer(sdp, {
        scopes: ['screen'],
        tvId: null,
        parentSessionId,
      });
      offering = false;
      if (this.link !== active) {
        void this.signaling.close(answer.sessionId, true).catch(() => undefined);
        return;
      }
      active.sessionId = answer.sessionId;
      step = 'scope-missing';
      if (!answer.scopes.includes('screen')) throw new Error('escopo de tela ausente');
      // O PC conta os 90 s da sessão a partir da oferta aceita, não do primeiro `s.mon`: a margem vale desde já.
      active.renew = setTimeout(() => this.renew(active), RENEW_MS);
      channel.addEventListener(
        'open',
        () => {
          if (this.link !== active) return;
          try {
            channel.send(JSON.stringify({ k: 'auth', token: answer.token }));
          } catch {
            this.fail(active, 'auth-send');
          }
        },
        { once: true },
      );
      step = 'remote-answer';
      await connection.setRemoteDescription({ type: 'answer', sdp: answer.sdp });
    } catch (error) {
      if (!link) connection?.close();
      if (offering) this.fail(link, offerFailureCause(error), 'cloud');
      else this.fail(link, step);
    }
  }

  /** A sessão caiu. Bloqueada, o PC avisa e fecha: é um aviso estável, não uma falha. */
  private lost(link: ScreenLink, cause: ScreenFailureCause): void {
    if (this.link !== link) return;
    // Hidden, the browser or the system may cut the session it keeps: nothing failed, the return opens a new one.
    if (!this.visible()) {
      clearTimeout(this.hiddenTimer);
      this.pauseHidden();
      return;
    }
    const phase = closingPhase(this.state());
    if (phase === 'failed') this.fail(link, cause);
    else this.finish(phase);
  }

  /**
   * Encerra por falha e registra a causa. Uma sessão que já não é a ativa não registra nada, e `finish` a tira de cena: cada
   * sessão conta uma falha só. `link` é `null` quando não há sessão aberta (ela não chegou a existir ou acabou de ser fechada).
   */
  private fail(
    link: ScreenLink | null,
    cause: ScreenFailureCause,
    transport: TelemetryTransport = 'direct',
  ): void {
    if (link && this.link !== link) return;
    this.cancelLockedRetry();
    this.telemetry.record({
      kind: 'command-failure',
      module: 'pc',
      code: screenFailureCode(cause),
      transport,
    });
    // Warm, a drop is replaced by itself with the last frame kept, until the attempts run out.
    if (this.scheduleReconnect(cause)) {
      if (link) this.finish('connecting', true);
      else this.phase.set('connecting');
      return;
    }
    this.cancelReconnect();
    this.failure.set(cause);
    if (link) this.finish('failed');
    else this.clearView('failed');
  }

  /**
   * Plans the next automatic attempt after `cause`; `false` when this drop is not retried (not warm, a refusal, the page
   * going away, a first open with no frame to keep) or the attempts in a row reached `reconnectFallbackAfter`.
   */
  private scheduleReconnect(cause: ScreenFailureCause): boolean {
    if (!this.warm() || this.leaving() || !retryableScreenFailure(cause)) return false;
    // Only a session that was on show is replaced by itself: a first open that fails says why at once.
    if (!this.hasFrame() && !this.reconnecting()) return false;
    if (this.reconnectAttempt >= this.reconnectFallbackAfter()) return false;
    const delays = this.reconnectDelaysMs();
    const delay = delays[Math.min(this.reconnectAttempt, delays.length - 1)] ?? 0;
    clearTimeout(this.reconnectTimer);
    this.reconnectDue.set(false);
    this.reconnecting.set(true);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined;
      this.reconnectDue.set(true);
    }, delay);
    return true;
  }

  private cancelReconnect(): void {
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = undefined;
    this.reconnectAttempt = 0;
    this.reconnectDue.set(false);
    this.reconnecting.set(false);
  }

  private unavailableCause(): ScreenFailureCause {
    return this.access.allowed() ? 'direct-lost' : 'access-lost';
  }

  protected toggleMode(): void {
    this.screenInput.toggleMode();
  }

  openTips(): void {
    if (!this.tipsConfig.enabled) return;
    this.tipsSeen.markSeen();
    this.tipsOpen.set(true);
  }

  protected toggleScroll(): void {
    this.screenInput.toggleScroll();
  }

  protected resetZoom(): void {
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

  private listen(link: ScreenLink): void {
    link.channel.addEventListener('close', () => this.lost(link, 'channel-closed'));
    link.channel.addEventListener('error', () => this.lost(link, 'channel-error'));
    link.connection.addEventListener('connectionstatechange', () => {
      // `disconnected` é passageiro (o próprio WebRTC se recupera): só `failed` encerra.
      if (link.connection.connectionState === 'failed') this.lost(link, 'connection-failed');
    });
    link.channel.addEventListener('message', ({ data }: MessageEvent<unknown>) => {
      if (this.link !== link) return;
      try {
        this.receive(link, data);
      } catch {
        this.lost(link, 'invalid-message');
      }
    });
    link.watchdog = setTimeout(() => this.lost(link, 'start-timeout'), START_TIMEOUT_MS);
  }

  private receive(link: ScreenLink, data: unknown): void {
    if (typeof data !== 'string') {
      const requested = link.requested;
      if (!(data instanceof ArrayBuffer) || link.painting || !requested) {
        throw new Error('quadro inválido');
      }
      // Dentro do pedido em andamento, o PC pode anunciar outro arranjo antes de capturar.
      const monitor = this.monitors().find((item) => item.id === requested.view.monitor.id);
      if (!monitor) throw new Error('monitor do quadro indisponível');
      const frame = link.assembler.push(data, expectedFrameSize(requested.width, monitor));
      if (frame) {
        link.painting = true;
        // O toque aguarda o quadro de um pedido feito com o novo arranjo.
        void this.paint(link, frame, requested.view).catch(() => this.fail(link, 'frame-paint'));
      }
      return;
    }
    const message = parseViewerMessage(data);
    switch (message.k) {
      case 's.mon': {
        // O PC manda a lista de monitores assim que a sessão autoriza, sem esperar pedido: é o sinal de que está pronto.
        const before = this.current();
        const beforeLayout = this.layout();
        const chosen = chooseMonitor(message.monitors, this.monitorId());
        this.monitors.set(message.monitors);
        this.monitorId.set(chosen.id);
        this.layout.set(message.layout);
        if (this.phase() !== 'live') {
          clearTimeout(link.watchdog);
          this.phase.set('live');
          // Hidden, the frames wait for the page to come back (see `visibilitychange`).
          if (this.visible()) link.loop.start();
        } else {
          // Se o monitor do pedido em andamento (não o selecionado) sumiu, o PC o descartou sem responder: ele é dado
          // como perdido.
          const requestedMonitorId = link.requested?.view.monitor.id;
          const gone =
            requestedMonitorId !== undefined &&
            !message.monitors.some((item) => item.id === requestedMonitorId);
          // Outra impressão é outro arranjo, mesmo com o monitor de mesmo número e tamanho (dois iguais, o primeiro desligado).
          if (arrangementChanged({ gone, beforeLayout, layout: message.layout, before, chosen })) {
            // Um toque que esperava o segundo e o zoom eram do quadro antigo: um clique atrasado cairia no lugar errado.
            this.settleTouch();
            this.resetZoom();
            // O pedido em andamento termina antes; o próximo já leva o monitor e o tamanho novos.
            link.loop.restart(gone);
          }
        }
        break;
      }
      case 's.same':
        if (this.state() === 'locked') this.state.set('ok');
        link.loop.answered(!this.active());
        break;
      case 's.cur':
        this.cursor.set(message.cursor);
        break;
      case 's.state':
        // O estado chega sem ser pedido (a cada mudança) e não responde a nenhum `s.get`: não mexe no laço. Bloqueada,
        // o PC fecha a sessão logo depois e `lost` mostra o aviso como fase própria, não como falha.
        this.state.set(message.state);
        if (message.state === 'stopped') {
          // O dono parou no PC: nada de renovar. Pode chegar antes do `s.mon` (a renovação de uma visualização já parada).
          this.finish('stopped');
        }
        break;
    }
  }

  /** Fim normal da sessão de tela (90 s): fecha esta e abre outra, em vez de esperar o PC encerrar. */
  private renew(link: ScreenLink): void {
    if (this.link !== link) return;
    // Hidden, there is nothing to renew for: the session closes and the return opens a new one.
    if (!this.visible()) {
      clearTimeout(this.hiddenTimer);
      this.pauseHidden();
      return;
    }
    const preferredMonitorId = this.monitorId();
    // The last frame stays on screen until the new session paints over it: the renewal does not show.
    this.finish('connecting', true);
    if (this.canOpen()) void this.open(preferredMonitorId);
    else this.fail(null, this.unavailableCause());
  }

  private async paint(
    link: ScreenLink,
    frame: ScreenViewerFrame,
    view: ScreenFrameView,
  ): Promise<void> {
    const bitmap = await createImageBitmap(new Blob(frame.chunks, { type: 'image/jpeg' }));
    try {
      const canvas = this.surface()?.nativeElement;
      if (this.link !== link || !canvas) return;
      // Confere também o tamanho que o decodificador devolveu.
      if (bitmap.width !== frame.width || bitmap.height !== frame.height) {
        throw new Error('imagem diverge do cabeçalho');
      }
      if (canvas.width !== bitmap.width) canvas.width = bitmap.width;
      if (canvas.height !== bitmap.height) canvas.height = bitmap.height;
      const context = canvas.getContext('2d');
      if (!context) throw new Error('canvas indisponível');
      context.drawImage(bitmap, 0, 0);
      this.ratio.set(bitmap.width / bitmap.height);
      this.painted.set(view);
      this.hasFrame.set(true);
    } finally {
      bitmap.close();
    }
    if (this.link !== link) return;
    link.painting = false;
    if (this.state() === 'locked') this.state.set('ok');
    // The first real frame after a reopen means the normal desktop is back.
    if (this.lockedRetry !== null) this.cancelLockedRetry();
    // A frame from the new session: the reconnect is over and the next drop starts counting again.
    if (this.reconnecting() || this.reconnectAttempt > 0) this.cancelReconnect();
    link.loop.answered(!this.active());
  }

  /**
   * Closes the screen session and moves to `next`. With `keepView` the last frame, the monitor list and the zoom stay on
   * screen for the session that replaces it (renewal, reconnect, back from the background).
   */
  private finish(next: ScreenPhase, keepView = false): void {
    const preferredMonitorId = this.monitorId();
    if (next !== 'locked' && next !== 'connecting') this.cancelLockedRetry();
    if (next !== 'connecting' && next !== 'paused') this.cancelReconnect();
    const link = this.link;
    if (!link) {
      if (next === 'idle' && this.phase() !== 'failed') this.clearView('idle');
      return;
    }
    this.link = null;
    clearTimeout(link.watchdog);
    clearTimeout(link.renew);
    link.loop.stop();
    link.channel.close();
    link.connection.close();
    if (link.sessionId !== null) {
      void this.signaling.close(link.sessionId, true).catch(() => undefined);
    }
    if (keepView) this.phase.set(next);
    else this.clearView(next);
    if (next === 'locked') {
      this.lockedMonitorId = preferredMonitorId;
      this.scheduleLockedRetry(preferredMonitorId);
    }
  }

  /** Takes the last frame, the monitor list, the zoom and any pending touch off the screen and moves to `next`. */
  private clearView(next: ScreenPhase): void {
    this.settleTouch();
    this.resetZoom();
    this.touchNotice.set(null);
    const canvas = this.surface()?.nativeElement;
    if (canvas && this.hasFrame()) {
      canvas.width = 1;
      canvas.height = 1;
    }
    this.hasFrame.set(false);
    this.cursor.set(null);
    this.monitors.set([]);
    this.monitorId.set(null);
    this.layout.set(null);
    this.painted.set(null);
    this.phase.set(next);
  }

  /**
   * The PC closed the screen because Windows switched to the secure desktop (lock screen, UAC or a password prompt), which
   * a process in the user session can neither capture nor send input to. Nothing here can answer that prompt, but it is
   * usually short: the page tries again with a growing wait until a frame arrives, the user leaves or stops, or the limit
   * passes. Each attempt is a normal open (same approval, same checks on the PC).
   */
  private scheduleLockedRetry(monitorId: number | null): void {
    const retry = this.lockedRetry ?? { monitorId, attempt: 0, waited: 0 };
    if (retry.timer !== undefined) return;
    if (monitorId !== null) retry.monitorId = monitorId;
    const delay =
      LOCKED_RETRY_DELAYS_MS[Math.min(retry.attempt, LOCKED_RETRY_DELAYS_MS.length - 1)] ?? 0;
    if (!this.canOpen() || delay <= 0 || retry.waited + delay > LOCKED_RETRY_LIMIT_MS) {
      this.cancelLockedRetry();
      return;
    }
    retry.attempt += 1;
    retry.waited += delay;
    retry.timer = setTimeout(() => {
      if (this.lockedRetry !== retry) return;
      retry.timer = undefined;
      if (this.link || this.phase() !== 'locked' || !this.canOpen()) {
        this.cancelLockedRetry();
        return;
      }
      void this.open(retry.monitorId);
    }, delay);
    this.lockedRetry = retry;
    this.autoResume.set(true);
  }

  private cancelLockedRetry(): void {
    if (this.lockedRetry?.timer !== undefined) clearTimeout(this.lockedRetry.timer);
    this.lockedRetry = null;
    this.autoResume.set(false);
  }
}
