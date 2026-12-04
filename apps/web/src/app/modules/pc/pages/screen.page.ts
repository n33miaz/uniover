import { DOCUMENT } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  computed,
  effect,
  inject,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import {
  DirectChannel,
  DirectNotSent,
  DirectOfferRefusal,
  DirectSignaling,
  PC_RTC_FACTORY,
  gatherDirectIce,
} from '../../../core/direct/direct-channel';
import { AccountScope } from '../../../core/session/account-scope';
import { ClientTelemetry, TelemetryTransport } from '../../../core/telemetry/client-telemetry';
import { QuickTour } from '../../../shared/ui/quick-tour';
import { pcFailureOf } from '../data/pc-failure';
import { PcStore } from '../data/pc-store';
import { PcScreenAccess } from '../data/screen-access';
import {
  ScreenFailureCause,
  offerFailureCause,
  screenFailureCode,
  screenFailureDetail,
} from '../data/screen-failure';
import {
  DEFAULT_SCREEN_TOUCH,
  ImageView,
  ScreenTouch,
  tapTarget,
  type TouchPoint,
} from '../data/screen-touch';
import {
  ScreenFrameLoop,
  ScreenViewerFrameAssembler,
  parseViewerMessage,
  type ScreenCursor,
  type ScreenMonitor,
  type ScreenViewState,
  type ScreenViewerFrame,
} from '../data/screen-viewer';
import { PadGesture } from '../input/pad-gesture';
import { PcLiveKeyboard } from '../ui/live-keyboard';

const START_TIMEOUT_MS = 20_000;
/** A API encerra a sessão de tela em 90 s; a página reabre sozinha um pouco antes, sem o usuário perceber mais que um piscar. */
const RENEW_MS = 75_000;
/** A imagem não precisa passar da largura que o aparelho consegue mostrar (e 1280 basta para ler texto). */
const MAX_WIDTH = 1280;
/** O menor que o PC aceita. */
const MIN_WIDTH = 128;

/**
 * A tela cheia: pela Fullscreen API (`api`) ou, onde ela não existe ou recusa (o iPhone), pelo recuo em CSS (`css`), que fixa
 * a tela sobre a página inteira.
 */
type FullscreenMode = 'off' | 'api' | 'css';

/** Os nomes antigos do WebKit, que o Safari ainda usa em alguns aparelhos. */
interface WebkitFullscreenElement {
  webkitRequestFullscreen?: () => Promise<void> | void;
}
interface WebkitFullscreenDocument {
  webkitFullscreenEnabled?: boolean;
  webkitFullscreenElement?: Element | null;
  webkitExitFullscreen?: () => Promise<void> | void;
}

/** Como o dedo age na imagem: toca no ponto (posição absoluta) ou move o ponteiro como no touchpad. */
type TouchMode = 'direct' | 'pad';

type Phase = 'idle' | 'connecting' | 'live' | 'paused' | 'locked' | 'failed';

/** O monitor e o arranjo (`s.mon`) de um pedido de quadro: o que o quadro que responde a ele mostra. */
interface FrameView {
  readonly monitor: ScreenMonitor;
  readonly layout: number | null;
}

interface Link {
  readonly connection: RTCPeerConnection;
  readonly channel: RTCDataChannel;
  readonly assembler: ScreenViewerFrameAssembler;
  readonly loop: ScreenFrameLoop;
  readonly parentSessionId: string;
  sessionId: string | null;
  painting: boolean;
  /** O monitor, o arranjo e a largura do último `s.get` enviado (um pedido por vez). */
  requested?: { readonly view: FrameView; readonly width: number };
  watchdog?: ReturnType<typeof setTimeout>;
  renew?: ReturnType<typeof setTimeout>;
}

/**
 * A tela do PC ao vivo, em "foto ao vivo": pede um JPEG de cada vez ao PC (`s.get`), desenha e só então pede o próximo.
 * Só aparece para o dono, com o PC declarando a capacidade (atrás do `pc_screen`). Para de pedir quando a página fica
 * oculta ou é fechada, e fecha a sessão da tela junto.
 */
@Component({
  selector: 'app-pc-screen-page',
  imports: [QuickTour, PcLiveKeyboard],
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
      <app-quick-tour [tourId]="'pc-screen'" [heading]="tourHeading" [steps]="tourSteps" />
      <!-- O que entra na tela cheia: os controles, a imagem, os avisos e o campo escondido do teclado (o que fica fora do
           elemento em tela cheia não aparece, e o teclado não abriria). -->
      <div
        #shell
        class="shell"
        [class.full]="fullscreen() !== 'off'"
        [class.pseudo]="fullscreen() === 'css'"
      >
        @if (monitors().length > 1) {
          <div
            class="monitors"
            role="group"
            aria-label="Monitores"
            i18n-aria-label="@@pc.screen.monitors"
            (pointerdown)="holdKeyboard()"
          >
            @for (item of monitors(); track item.id; let index = $index) {
              <button
                type="button"
                [attr.aria-pressed]="item.id === monitorId()"
                (click)="selectMonitor(item.id); keepKeyboard()"
              >
                <span i18n="@@pc.screen.monitor">Monitor {{ index + 1 }}</span>
              </button>
            }
          </div>
        }
        @if (access.touch() && hasFrame()) {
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
                (click)="toggleScroll(); keepKeyboard()"
              >
                <span i18n="@@pc.screen.scroll">Rolar</span>
              </button>
              @if (zoomed()) {
                <button type="button" (click)="resetZoom(); keepKeyboard()">
                  <span i18n="@@pc.screen.zoom.reset">Zoom 1x</span>
                </button>
              }
            }
          </div>
        }
        @if (hasFrame() || fullscreen() !== 'off') {
          <div
            class="controls"
            role="group"
            aria-label="Teclado e tela cheia"
            i18n-aria-label="@@pc.screen.controls"
            (pointerdown)="holdKeyboard()"
          >
            @if (hasFrame()) {
              <!-- O foco do campo tem de nascer neste toque (no iPhone, fora dele o teclado não abre). -->
              <button
                type="button"
                class="keyboard"
                [attr.aria-pressed]="typing()"
                [disabled]="!store.canSend()"
                (click)="toggleKeyboard(); keepKeyboard()"
              >
                <span i18n="@@pc.screen.keyboard">Teclado</span>
              </button>
            }
            <button
              type="button"
              class="fullscreen"
              [attr.aria-pressed]="fullscreen() !== 'off'"
              (click)="toggleFullscreen(); keepKeyboard()"
            >
              @if (fullscreen() === 'off') {
                <span i18n="@@pc.screen.fullscreen.enter">Tela cheia</span>
              } @else {
                <span i18n="@@pc.screen.fullscreen.exit">Sair da tela cheia</span>
              }
            </button>
          </div>
        }
        <div class="frame" [style.--ratio]="ratio()">
          <div
            #stage
            class="stage"
            [class.touch]="access.touch()"
            [hidden]="!hasFrame()"
            (pointerdown)="onDown($event)"
            (pointermove)="onMove($event)"
            (pointerup)="onUp($event)"
            (pointercancel)="onCancel()"
          >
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
          </div>
        </div>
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
          @if (showApprovalRetry()) {
            <button
              type="button"
              class="secondary ui-btn retry"
              [disabled]="retryingApproval()"
              (click)="retryApproval()"
            >
              <span i18n="@@pc.screen.approval-retry">Tentar de Novo</span>
            </button>
          }
        }
        @if (phase() === 'live' || phase() === 'connecting') {
          <button type="button" class="action" (click)="stop()" i18n="@@pc.screen.stop">
            Parar
          </button>
        } @else {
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
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      gap: var(--space-3);
    }
    /* O campo escondido do teclado se posiciona por aqui. */
    .shell {
      position: relative;
      display: flex;
      flex-direction: column;
      gap: var(--space-3);
      min-width: 0;
    }
    /*
     * Fixa a tela sobre a página inteira em qualquer modo: na Fullscreen API isso não muda nada; sem ela (iPhone), ou com um
     * navegador que aceita o pedido e não entra, é o que dá à imagem a altura toda (abaixo só do aviso de versão nova).
     */
    .shell.full {
      position: fixed;
      inset: 0;
      z-index: 900;
      box-sizing: border-box;
      width: 100%;
      height: 100%;
      padding: max(var(--space-2), env(safe-area-inset-top))
        max(var(--space-2), env(safe-area-inset-right))
        max(var(--space-2), env(safe-area-inset-bottom))
        max(var(--space-2), env(safe-area-inset-left));
      gap: var(--space-2);
      background: var(--a-bg);
      overflow: hidden;
    }
    .frame {
      min-width: 0;
    }
    /*
     * Em tela cheia a imagem ocupa o espaço que sobra sem distorcer: o palco tem sempre a proporção da imagem (o toque mapeia
     * o palco inteiro para a imagem inteira), centrado e limitado pela largura e pela altura livres.
     */
    .shell.full .frame {
      flex: 1 1 auto;
      min-height: 0;
      container-type: size;
      display: flex;
      align-items: center;
      justify-content: center;
    }
    .shell.full .stage {
      flex: none;
      width: min(100cqw, calc(100cqh * var(--ratio)));
    }
    .stage {
      position: relative;
      line-height: 0;
      border: 1px solid var(--a-line);
      border-radius: var(--radius);
      overflow: hidden;
      background: var(--a-surface);
    }
    .stage.touch {
      touch-action: none;
      user-select: none;
      -webkit-user-select: none;
      -webkit-touch-callout: none;
    }
    .view {
      position: relative;
      transform-origin: 0 0;
    }
    .tools,
    .controls {
      display: flex;
      flex-wrap: wrap;
      gap: var(--space-2);
    }
    .tools button,
    .controls button {
      min-height: 44px;
      padding: 0 var(--space-4);
      border: 1px solid var(--a-line);
      border-radius: var(--radius);
      background: var(--a-surface);
      color: var(--a-ink);
      font: inherit;
      font-weight: 650;
      cursor: pointer;
      touch-action: manipulation;
    }
    .tools button[aria-pressed='true'],
    .controls button[aria-pressed='true'] {
      background: var(--a-accent-soft);
      border-color: var(--a-accent);
    }
    canvas {
      display: block;
      width: 100%;
      height: auto;
    }
    .cursor {
      position: absolute;
      width: 18px;
      height: 18px;
      fill: var(--a-ink);
      stroke: var(--a-surface);
      stroke-width: 1.5;
      pointer-events: none;
    }
    .monitors {
      display: flex;
      flex-wrap: wrap;
      gap: var(--space-2);
    }
    .monitors button,
    .action {
      min-height: 44px;
      padding: 0 var(--space-4);
      border: 1px solid var(--a-line);
      border-radius: var(--radius);
      background: var(--a-surface);
      color: var(--a-ink);
      font: inherit;
      font-weight: 650;
      cursor: pointer;
      touch-action: manipulation;
    }
    .monitors button[aria-pressed='true'] {
      background: var(--a-accent-soft);
      border-color: var(--a-accent);
    }
    button:focus-visible {
      outline: 3px solid var(--a-accent);
      outline-offset: 2px;
    }
    button:disabled {
      opacity: 0.5;
    }
    .note {
      margin: 0;
      color: var(--a-ink2);
    }
    .retry {
      align-self: flex-start;
    }
  `,
})
export class ScreenPage {
  protected readonly access = inject(PcScreenAccess);
  private readonly direct = inject(DirectChannel);
  private readonly accountId = inject(AccountScope).id;
  private readonly signaling = inject(DirectSignaling);
  private readonly factory = inject(PC_RTC_FACTORY);
  private readonly doc = inject(DOCUMENT);
  protected readonly store = inject(PcStore);
  private readonly telemetry = inject(ClientTelemetry);
  private readonly surface = viewChild<ElementRef<HTMLCanvasElement>>('surface');
  private readonly stage = viewChild<ElementRef<HTMLElement>>('stage');
  private readonly view = new ImageView(1, 1);
  private readonly zoom = signal({ scale: 1, panX: 0, panY: 0 });
  private link: Link | null = null;

  protected readonly phase = signal<Phase>('idle');
  protected readonly monitors = signal<readonly ScreenMonitor[]>([]);
  protected readonly monitorId = signal<number | null>(null);
  /** A impressão do arranjo do último `s.mon` (`null` num PC anterior ao toque na tela). */
  private readonly layout = signal<number | null>(null);
  /** O que o quadro NA TELA mostra (não o monitor selecionado, cujo quadro pode ainda estar a caminho). */
  private readonly painted = signal<FrameView | null>(null);
  protected readonly cursor = signal<ScreenCursor | null>(null);
  protected readonly state = signal<ScreenViewState>('ok');
  protected readonly hasFrame = signal(false);
  protected readonly mode = signal<TouchMode>('direct');
  protected readonly scrolling = signal(false);
  protected readonly touchNotice = signal<string | null>(null);
  /** O teclado do aparelho está aberto (o campo escondido tem o foco). */
  protected readonly typing = signal(false);
  protected readonly fullscreen = signal<FullscreenMode>('off');
  /** A proporção do quadro pintado: em tela cheia, o palco a segue para a imagem não distorcer. */
  protected readonly ratio = signal(16 / 9);
  private readonly keyboard = viewChild(PcLiveKeyboard);
  private readonly shell = viewChild<ElementRef<HTMLElement>>('shell');
  protected readonly tourHeading = $localize`:@@pc.screen.tour.heading:Como usar a tela do PC`;
  protected readonly tourSteps = [
    $localize`:@@pc.screen.tour.open:Para conectar seu primeiro computador, use Conectar o PC. Com os dois aparelhos na mesma rede, abra a aba Tela e toque em Ver a tela.`,
    $localize`:@@pc.screen.tour.touch:Quando os controles aparecerem, toque na imagem para interagir, usar o Teclado ou entrar em Tela cheia. Para mover o ponteiro como em um touchpad, toque em Toque direto.`,
    $localize`:@@pc.screen.tour.permission:Cada conta e cada aparelho têm autorização própria: se o PC perguntar na tela dele, confirme lá. Se não abrir, o aviso abaixo indica se falta liberar a conta no servidor, aprovar este aparelho no PC ou desbloquear o Windows.`,
  ];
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
  protected readonly zoomed = computed(() => this.zoom().scale > 1);
  protected readonly viewTransform = computed(() => {
    const { scale, panX, panY } = this.zoom();
    return scale === 1 ? null : `translate(${panX}px, ${panY}px) scale(${scale})`;
  });

  /** Os dedos no modo "toque direto": clique, clique direito, duplo e arrasto pela posição absoluta. */
  private readonly touch = new ScreenTouch(
    {
      tap: (button, action, at) => this.tapAt(button, action, at),
      drag: (at) => this.dragTo(at),
      pinch: (factor, center, dx, dy) => this.pinchView(factor, center, dx, dy),
      scroll: (dx, dy) => this.store.scrollPointer(dx, dy),
    },
    DEFAULT_SCREEN_TOUCH,
  );

  /** Os dedos no modo touchpad sobre a imagem: o movimento relativo de sempre. */
  private readonly pad = new PadGesture({
    move: (dx, dy, elapsedMs) => this.store.movePointer(dx, dy, elapsedMs),
    scroll: (dx, dy, elapsedMs) => this.store.scrollPointer(dx, dy, elapsedMs),
    tap: (button) => void this.store.click(button),
    dragStart: () => void this.store.startDrag(),
    dragEnd: () => void this.store.release(),
  });

  protected readonly canOpen = computed(
    () => this.access.allowed() && this.factory !== null && this.direct.pcSessionId() !== null,
  );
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
  /** A causa da última falha (só vale na fase `failed`). */
  private readonly failure = signal<ScreenFailureCause | null>(null);
  protected readonly idleNotice = computed(() => {
    if (this.canOpen() || this.phase() !== 'idle') return null;
    return (
      this.refusalText(this.directBlock()) ??
      $localize`:@@pc.screen.waitDirect:Aguardando o canal direto do PC na rede local.`
    );
  });
  protected readonly notice = computed(() => {
    switch (this.phase()) {
      case 'connecting':
        return $localize`:@@pc.screen.connecting:Abrindo a tela do PC…`;
      case 'failed':
        return this.failureText(this.failure());
      case 'paused':
        return $localize`:@@pc.screen.paused:A tela parou porque a página ficou oculta.`;
      case 'locked':
        return this.lockedText();
    }
    if (this.phase() !== 'live') return null;
    if (this.state() === 'locked') return this.lockedText();
    if (this.state() === 'elevated') {
      return $localize`:@@pc.screen.elevated:Há uma janela de administrador na tela: o Windows não deixa controlá-la daqui.`;
    }
    return null;
  });

  private failureText(cause: ScreenFailureCause | null): string {
    const refused = this.refusalText(cause);
    if (refused !== null) return refused;
    const generic = $localize`:@@pc.screen.failed:Não foi possível mostrar a tela do PC.`;
    return cause === null ? generic : `${generic} ${screenFailureDetail(cause)}`;
  }

  private refusalText(cause: ScreenFailureCause | null): string | null {
    switch (cause) {
      case 'forbidden':
        return $localize`:@@pc.screen.refused.server:O servidor não liberou a visualização da tela do PC para esta conta.`;
      case 'device-denied':
        return $localize`:@@pc.screen.refused.pc:O PC não permitiu este aparelho a ver a tela. Aguarde uma hora e tente novamente.`;
      case 'device-pending':
        return $localize`:@@pc.screen.approval-pending:Para ver a tela, aprove este aparelho no PC.`;
      case 'device-unknown':
        return $localize`:@@pc.screen.approval-unknown:O PC ainda não reconheceu este aparelho. Tente novamente.`;
      default:
        return null;
    }
  }

  private lockedText(): string {
    return $localize`:@@pc.screen.locked:PC bloqueado ou permissão pendente do Windows na tela: desbloqueie ou confirme no PC.`;
  }

  constructor() {
    let account = this.accountId();
    effect(() => {
      const current = this.accountId();
      if (current === account) return;
      account = current;
      untracked(() => {
        this.finish('idle');
        this.leaveFullscreen();
        this.phase.set('idle');
        this.state.set('ok');
        this.failure.set(null);
        this.touchNotice.set(null);
        this.retryingApproval.set(false);
      });
    });
    // O palco muda de tamanho (girar o aparelho, a barra do navegador): o zoom e o deslocamento são ajustados e aplicados já,
    // para o toque seguinte usar a mesma transformação da imagem na tela.
    effect((onCleanup) => {
      const stage = this.stage()?.nativeElement;
      if (!stage || typeof ResizeObserver !== 'function') return;
      const observer = new ResizeObserver(() => this.syncStage());
      observer.observe(stage);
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
    let resume = false;
    const visibility = () => {
      if (this.doc.visibilityState === 'hidden') {
        resume = this.link !== null;
        if (resume) this.finish('paused');
      } else if (resume) {
        resume = false;
        if (this.canOpen()) void this.open();
      }
    };
    const hide = () => {
      resume = false;
      this.finish('idle');
    };
    // Esc, o voltar do Android ou o próprio navegador encerram a tela cheia da API: o botão acompanha.
    const fullscreenChange = () => {
      const element = this.fullscreenElement();
      const own = element !== null && element === this.shell()?.nativeElement;
      if (this.fullscreen() === 'api') {
        if (!own) this.fullscreen.set('off');
      } else if (own) {
        // O pedido pendente foi atendido depois de a página já ter saído: desfaz a tela cheia concedida tarde.
        this.exitNativeFullscreen();
      }
    };
    this.doc.addEventListener('visibilitychange', visibility);
    this.doc.addEventListener('fullscreenchange', fullscreenChange);
    this.doc.addEventListener('webkitfullscreenchange', fullscreenChange);
    this.doc.defaultView?.addEventListener('pagehide', hide);
    inject(DestroyRef).onDestroy(() => {
      this.doc.removeEventListener('visibilitychange', visibility);
      this.doc.removeEventListener('fullscreenchange', fullscreenChange);
      this.doc.removeEventListener('webkitfullscreenchange', fullscreenChange);
      this.doc.defaultView?.removeEventListener('pagehide', hide);
      // Sair da página encerra a tela cheia (a da API ficaria presa a um elemento que deixou de existir).
      this.leaveFullscreen();
      hide();
    });
  }

  /** O botão do teclado abre e fecha o teclado do aparelho; o foco tem de nascer neste toque (regra do iOS). */
  protected toggleKeyboard(): void {
    const keyboard = this.keyboard();
    if (!keyboard) return;
    if (keyboard.active) keyboard.close();
    else keyboard.open();
  }

  /** Começo de um toque nos controles: a perda de foco que vem junto não é o sistema fechando o teclado. */
  protected holdKeyboard(): void {
    this.keyboard()?.holdFocus();
  }

  /** Tocar num controle tira o foco do campo: no modo teclado ele volta (o teclado do aparelho não fecha). */
  protected keepKeyboard(): void {
    this.keyboard()?.restore();
  }

  /**
   * Entra ou sai da tela cheia. Só muda a moldura: a sessão, o monitor selecionado, o zoom e a aprovação seguem como estão (o
   * palco muda de tamanho e o observador de tamanho ajusta o deslocamento, como ao girar o aparelho).
   */
  protected toggleFullscreen(): void {
    if (this.fullscreen() !== 'off') {
      this.leaveFullscreen();
      return;
    }
    const shell = this.shell()?.nativeElement as
      (HTMLElement & WebkitFullscreenElement) | undefined;
    if (!shell) return;
    const request = shell.requestFullscreen ?? shell.webkitRequestFullscreen;
    const doc = this.doc as Document & WebkitFullscreenDocument;
    const enabled = doc.fullscreenEnabled ?? doc.webkitFullscreenEnabled;
    if (typeof request !== 'function' || enabled === false) {
      this.fullscreen.set('css');
      return;
    }
    this.fullscreen.set('api');
    // Recusada (fora do toque, política do navegador): o recuo em CSS assume.
    const refused = () => {
      if (this.fullscreen() === 'api' && this.fullscreenElement() !== shell)
        this.fullscreen.set('css');
    };
    // Concedida depois de a página já ter saído (saiu ou deixou a página enquanto o pedido esperava): desfaz a tela cheia.
    // O ouvinte de `fullscreenchange` não alcança a saída da página (desliga junto com ela), mas esta promessa, sim.
    const granted = () => {
      if (this.fullscreen() !== 'api' && this.fullscreenElement() === shell)
        this.exitNativeFullscreen();
    };
    try {
      const result = request.call(shell);
      if (result && typeof result.then === 'function') result.then(granted, refused);
    } catch {
      refused();
    }
  }

  /** Esc: fecha a cobertura em CSS, ou a que ficou só em CSS porque o navegador aceitou o pedido e não entrou. */
  protected exitFullscreenOverlay(): void {
    const mode = this.fullscreen();
    if (mode === 'css') {
      this.fullscreen.set('off');
      return;
    }
    // No modo `api` de verdade o navegador fica com o Esc e não o entrega à página: o que chega aqui é só a cobertura pendente.
    if (mode === 'api' && this.fullscreenElement() !== this.shell()?.nativeElement) {
      this.fullscreen.set('off');
    }
  }

  private leaveFullscreen(): void {
    const mode = this.fullscreen();
    this.fullscreen.set('off');
    if (mode !== 'api') return;
    const shell = this.shell()?.nativeElement;
    if (!shell || this.fullscreenElement() !== shell) return;
    this.exitNativeFullscreen();
  }

  private exitNativeFullscreen(): void {
    const doc = this.doc as Document & WebkitFullscreenDocument;
    const exit = doc.exitFullscreen ?? doc.webkitExitFullscreen;
    if (typeof exit !== 'function') return;
    try {
      const result = exit.call(doc);
      if (result && typeof result.then === 'function') result.then(undefined, () => undefined);
    } catch {
      // O navegador já saiu por conta própria.
    }
  }

  private fullscreenElement(): Element | null {
    const doc = this.doc as Document & WebkitFullscreenDocument;
    return doc.fullscreenElement ?? doc.webkitFullscreenElement ?? null;
  }

  protected stop(): void {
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
    this.phase.set('connecting');
    this.state.set('ok');
    this.failure.set(null);
    let step: ScreenFailureCause = 'setup';
    let offering = false;
    let link: Link | null = null;
    let connection: RTCPeerConnection | null = null;
    try {
      connection = this.factory();
      const channel = connection.createDataChannel('screen', { ordered: true });
      channel.binaryType = 'arraybuffer';
      const active: Link = {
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
  private lost(link: Link, cause: ScreenFailureCause): void {
    if (this.link !== link) return;
    if (this.state() === 'locked') this.finish('locked');
    else this.fail(link, cause);
  }

  /**
   * Encerra por falha e registra a causa. Uma sessão que já não é a ativa não registra nada, e `finish` a tira de cena: cada
   * sessão conta uma falha só. `link` é `null` quando não há sessão aberta (ela não chegou a existir ou acabou de ser fechada).
   */
  private fail(
    link: Link | null,
    cause: ScreenFailureCause,
    transport: TelemetryTransport = 'direct',
  ): void {
    if (link && this.link !== link) return;
    this.failure.set(cause);
    this.telemetry.record({
      kind: 'command-failure',
      module: 'pc',
      code: screenFailureCode(cause),
      transport,
    });
    if (link) this.finish('failed');
    else this.phase.set('failed');
  }

  private unavailableCause(): ScreenFailureCause {
    return this.access.allowed() ? 'direct-lost' : 'access-lost';
  }

  protected toggleMode(): void {
    this.settleTouch();
    this.mode.update((mode) => (mode === 'direct' ? 'pad' : 'direct'));
  }

  protected toggleScroll(): void {
    this.settleTouch();
    this.scrolling.update((on) => !on);
    this.touch.scrolling = this.scrolling();
  }

  protected resetZoom(): void {
    this.view.reset();
    this.syncZoom();
  }

  protected onDown(event: PointerEvent): void {
    if (!this.access.touch() || !this.hasFrame()) return;
    event.preventDefault();
    (event.currentTarget as Element | null)?.setPointerCapture?.(event.pointerId);
    const at = this.pointOf(event);
    if (!at) return;
    const id = event.pointerId ?? 0;
    if (this.mode() === 'pad') {
      if (!this.pad.active) this.store.beginGesture();
      this.pad.down(id, at.x, at.y, event.timeStamp);
    } else {
      // O quadro na tela ainda não é o do monitor selecionado, ou o palco mudou e a transformação nova ainda não foi aplicada:
      // este toque não sai (o próximo, já sobre a imagem certa, sai).
      if (this.syncStage() || !this.touchReady()) return;
      this.touch.down(id, at.x, at.y, event.timeStamp);
    }
  }

  protected onMove(event: PointerEvent): void {
    const at = this.pointOf(event);
    if (!at) return;
    const id = event.pointerId ?? 0;
    if (this.mode() === 'pad') this.pad.move(id, at.x, at.y, event.timeStamp);
    else this.touch.move(id, at.x, at.y);
  }

  protected onUp(event: PointerEvent): void {
    const id = event.pointerId ?? 0;
    if (this.mode() === 'pad') {
      this.pad.up(id, event.timeStamp);
      if (!this.pad.active) this.store.endGesture();
    } else {
      this.touch.up(id, event.timeStamp);
    }
  }

  protected onCancel(): void {
    this.settleTouch();
  }

  /** O que estiver apertado é solto e o que esperava um segundo toque é descartado: o botão nunca fica preso. */
  private settleTouch(): void {
    const padDragging = this.pad.dragging;
    this.touch.cancel();
    this.pad.cancel();
    if (padDragging) void this.store.release();
  }

  /**
   * Leva o tamanho do palco ao modelo do zoom e aplica a transformação. Devolve se a transformação mudou: aí o que o dedo tocava
   * foi mapeado com a anterior, e o gesto em curso é encerrado (o botão é solto, o toque que esperava o segundo é esquecido).
   */
  private syncStage(): boolean {
    const stage = this.stage()?.nativeElement;
    if (!stage || stage.clientWidth <= 0 || stage.clientHeight <= 0) return false;
    const size = this.view.size;
    if (size.width === stage.clientWidth && size.height === stage.clientHeight) return false;
    const moved = this.view.resize(stage.clientWidth, stage.clientHeight);
    this.syncZoom();
    if (moved) this.settleTouch();
    return moved;
  }

  /** O ponto do dedo em pixels do quadro da imagem (sem a borda do quadro). */
  private pointOf(event: PointerEvent): TouchPoint | null {
    const stage = this.stage()?.nativeElement;
    if (!stage) return null;
    const rect = stage.getBoundingClientRect();
    return {
      x: event.clientX - rect.left - stage.clientLeft,
      y: event.clientY - rect.top - stage.clientTop,
    };
  }

  /**
   * O alvo no quadro PINTADO, com a transformação aplicada a ele. Só com o quadro certo na tela (`touchReady`), exceto a soltura
   * (`release`): o `UP` sempre sai, para o botão nunca ficar preso (o PC solta sem mover se o arranjo mudou).
   */
  private targetAt(at: TouchPoint, release = false) {
    const painted = this.painted();
    if (!painted || (!release && !this.touchReady())) return null;
    return tapTarget(painted.monitor, painted.layout ?? 0, this.view.toImage(at), this.view.size);
  }

  private tapAt(
    button: 'LEFT' | 'RIGHT',
    action: 'CLICK' | 'DOUBLE' | 'DOWN' | 'UP',
    at: TouchPoint,
  ): void {
    const target = this.targetAt(at, action === 'UP');
    if (!target) return;
    if (!this.direct.accepts('pc.tap.v1')) {
      this.touchNotice.set(this.noChannelText());
      return;
    }
    this.direct.command('pc.tap.v1', { ...target, button, action }).then(
      () => this.touchNotice.set(null),
      (error: unknown) => this.touchNotice.set(this.refusal(error)),
    );
  }

  private dragTo(at: TouchPoint): void {
    const target = this.targetAt(at);
    if (!target) return;
    try {
      this.direct.sendAbsolute(target);
    } catch (error) {
      this.touchNotice.set(this.refusal(error));
    }
  }

  private pinchView(factor: number, center: TouchPoint, dx: number, dy: number): void {
    this.view.pinch(factor, center, dx, dy);
    this.syncZoom();
  }

  private syncZoom(): void {
    this.zoom.set({ scale: this.view.scale, panX: this.view.panX, panY: this.view.panY });
  }

  private refusal(error: unknown): string {
    if (error instanceof DirectNotSent) return this.noChannelText();
    const code = (error as { error?: { agentError?: unknown } } | null)?.error?.agentError;
    if (code === 'stale_layout') {
      return $localize`:@@pc.screen.stale:Os monitores do PC mudaram. Espere a imagem atualizar e toque de novo.`;
    }
    const failure = pcFailureOf(error);
    return failure.kind === 'elevated'
      ? $localize`:@@pc.screen.tap.elevated:Há uma janela de administrador nesse ponto: o Windows não deixa clicar nela daqui.`
      : $localize`:@@pc.screen.tap.failed:O toque não chegou ao PC.`;
  }

  private noChannelText(): string {
    return $localize`:@@pc.screen.tap.channel:O toque na tela precisa do canal direto com o PC, que não está ativo agora.`;
  }

  protected selectMonitor(id: number): void {
    const link = this.link;
    if (!link || id === this.monitorId() || !this.monitors().some((item) => item.id === id)) return;
    this.settleTouch();
    this.resetZoom();
    this.monitorId.set(id);
    link.loop.restart();
  }

  private listen(link: Link): void {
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

  private receive(link: Link, data: unknown): void {
    if (typeof data !== 'string') {
      const requested = link.requested;
      if (!(data instanceof ArrayBuffer) || link.painting || !requested) {
        throw new Error('quadro inválido');
      }
      // Dentro do pedido em andamento, o PC pode anunciar outro arranjo antes de capturar.
      const monitor = this.monitors().find((item) => item.id === requested.view.monitor.id);
      if (!monitor) throw new Error('monitor do quadro indisponível');
      const width = Math.min(requested.width, monitor.width);
      const frame = link.assembler.push(data, {
        width,
        height: Math.max(1, Math.round((monitor.height * width) / monitor.width)),
      });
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
        const chosen =
          message.monitors.find((item) => item.id === this.monitorId()) ??
          message.monitors.find((item) => item.primary) ??
          message.monitors[0];
        this.monitors.set(message.monitors);
        this.monitorId.set(chosen.id);
        this.layout.set(message.layout);
        if (!link.loop.active) {
          clearTimeout(link.watchdog);
          this.phase.set('live');
          link.loop.start();
        } else {
          // Se o monitor do pedido em andamento (não o selecionado) sumiu, o PC o descartou sem responder: ele é dado
          // como perdido.
          const requestedMonitorId = link.requested?.view.monitor.id;
          const gone =
            requestedMonitorId !== undefined &&
            !message.monitors.some((item) => item.id === requestedMonitorId);
          // Outra impressão é outro arranjo, mesmo com o monitor de mesmo número e tamanho (dois iguais, o primeiro desligado).
          if (
            gone ||
            beforeLayout !== message.layout ||
            before === null ||
            before.id !== chosen.id ||
            before.width !== chosen.width ||
            before.height !== chosen.height
          ) {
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
        link.loop.answered();
        break;
      case 's.cur':
        this.cursor.set(message.cursor);
        break;
      case 's.state':
        // O estado chega sem ser pedido (a cada mudança) e não responde a nenhum `s.get`: não mexe no laço. Bloqueada,
        // o PC fecha a sessão logo depois e `lost` mostra o aviso como fase própria, não como falha.
        this.state.set(message.state);
        break;
    }
  }

  /** Fim normal da sessão de tela (90 s): fecha esta e abre outra, em vez de esperar o PC encerrar. */
  private renew(link: Link): void {
    if (this.link !== link) return;
    const preferredMonitorId = this.monitorId();
    this.finish('connecting');
    if (this.canOpen()) void this.open(preferredMonitorId);
    else this.fail(null, this.unavailableCause());
  }

  private async paint(link: Link, frame: ScreenViewerFrame, view: FrameView): Promise<void> {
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
    link.loop.answered();
  }

  private finish(next: Phase): void {
    const link = this.link;
    if (!link) {
      if (next === 'idle' && this.phase() !== 'failed') this.phase.set('idle');
      return;
    }
    this.link = null;
    this.settleTouch();
    this.resetZoom();
    this.touchNotice.set(null);
    clearTimeout(link.watchdog);
    clearTimeout(link.renew);
    link.loop.stop();
    link.channel.close();
    link.connection.close();
    if (link.sessionId !== null) {
      void this.signaling.close(link.sessionId, true).catch(() => undefined);
    }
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
}
