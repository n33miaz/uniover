import { PcAvailability } from '../../../core/modules/pc-availability';
import { modifierLabel } from '../data/pc-key-label';
import { DOCUMENT } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  effect,
  inject,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute } from '@angular/router';
import { PcArmed } from '../data/pc-armed';
import { MAX_BATCHES_IN_FLIGHT, MAX_KEYS_IN_FLIGHT, PcInput } from '../data/pc-input';
import { PcPrefs } from '../data/pc-prefs';
import { SessionState } from '../../../core/session/session-state';
import { PcStore } from '../data/pc-store';
import { PcSwitcher } from '../data/pc-switcher';
import { PC_MODIFIERS, type PcClickModifier, type PcKey, type PcModifier } from '../data/pc-types';
import { tick } from '../input/haptics';
import { PadButton, PadGesture, PadPoint, SwipeDirection } from '../input/pad-gesture';
import { ScrollInertia } from '../input/scroll-inertia';
import { PcActionBar } from '../ui/action-bar';
import { PcLiveKeyboard } from '../ui/live-keyboard';
import { PcKeyPanel } from '../ui/key-panel';
import { PC_KEYS_DESIGN, PcKeysOpen } from '../ui/pc-bottom-keys-state';
import { PcPadSettingsSheet } from '../ui/pad-settings-sheet';
import { PcScreenProbe } from '../ui/screen-probe';
import { PcShortcutSheet } from '../ui/shortcut-sheet';
import { ScreenWakeLock } from '../../../shared/input/screen-wake-lock';

/** Quanto tempo a falha de uma tecla fica na tela. */
const ERROR_MS = 4_000;

/** Quanto tempo o anel de um toque fica na tela. */
const RING_MS = 450;

/** What belongs to typing: with a physical keyboard, the mode lasts while the focus is in any of these. */
const TYPING_PARTS = 'app-pc-live-keyboard, app-pc-action-bar, app-pc-key-panel, .echo';

interface Ring {
  readonly id: number;
  readonly x: number;
  readonly y: number;
  readonly kind: 'left' | 'right' | 'middle';
}

/**
 * A tela principal do controle do PC: a superfície do touchpad enche tudo o que sobra. A barra de ações (Enter, apagar,
 * Esc, Tab, o painel de teclas e os atalhos) só existe com o teclado do celular aberto, colada nele. Um dedo move o ponteiro, um toque
 * clica, um dedo parado por um instante segura o botão esquerdo (o arrasto termina quando o dedo sai), dois dedos rolam e
 * um toque de dois dedos clica com o botão direito. Os botões Esquerdo, Arrastar e Direito só aparecem se a pessoa os ligar
 * nos ajustes. Enquanto a tela está aberta o aparelho não apaga a tela (onde o navegador permite).
 */
@Component({
  selector: 'app-pc-mouse-page',
  host: {
    '[attr.data-typing]': 'typing() ? "" : null',
    '[class.screen-probe]': 'screenProbe()',
    '(focusout)': 'onFocusOut($event)',
  },
  imports: [
    PcActionBar,
    PcKeyPanel,
    PcLiveKeyboard,
    PcPadSettingsSheet,
    PcScreenProbe,
    PcShortcutSheet,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="stage">
      @if (screenProbe()) {
        <app-pc-screen-probe />
      }
      <div
        #pad
        class="pad"
        role="group"
        aria-labelledby="pad-help"
        [class.active]="active()"
        [class.holding]="holding()"
        tabindex="0"
        (pointerdown)="onDown($event)"
        (pointermove)="onMove($event)"
        (pointerup)="onUp($event)"
        (pointercancel)="onCancel()"
        (contextmenu)="$event.preventDefault()"
        (keydown)="onKey($event)"
      >
        <!-- A região fica sempre no DOM e só o texto muda: o leitor de tela anuncia a mudança, não o elemento novo. -->
        <span class="holding-label" role="status">{{ holding() ? draggingLabel : '' }}</span>
        @if (!holding() && !prefs.hintSeen()) {
          <!-- Dica de primeiro uso: três gestos, sem frase; some ao primeiro toque e não volta. -->
          <span class="hints" aria-hidden="true">
            <svg viewBox="0 0 24 24">
              <circle cx="8" cy="12" r="3.5" />
              <path [attr.d]="'M14 12h7M18.5 9.5 21 12l-2.5 2.5'" />
            </svg>
            <svg viewBox="0 0 24 24">
              <circle cx="8" cy="9" r="3" />
              <circle cx="16" cy="9" r="3" />
              <path [attr.d]="'M12 15v6M9.5 18.5 12 21l2.5-2.5'" />
            </svg>
            <svg viewBox="0 0 24 24">
              <circle cx="12" cy="12" r="2.5" />
              <circle cx="12" cy="12" r="7.5" />
            </svg>
          </span>
        }
        @for (ring of rings(); track ring.id) {
          <!-- O iPhone não vibra: todo toque reconhecido nasce como um anel no ponto do dedo (decorativo). -->
          <span
            class="ring"
            aria-hidden="true"
            [attr.data-kind]="ring.kind"
            [style.left.px]="ring.x"
            [style.top.px]="ring.y"
          ></span>
        }
        @if (armedList().length > 0) {
          <span class="armed" role="status" [attr.aria-label]="armedLabel">
            @for (mod of armedList(); track mod) {
              <span class="armed-key">{{ label(mod) }}</span>
            }
          </span>
        }
      </div>
      <button
        type="button"
        class="settings"
        aria-label="Ajustes do touchpad"
        i18n-aria-label="@@pc.pad.settings"
        (click)="openSheet('settings')"
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path [attr.d]="'M4 7h9M17 7h3M4 17h3M11 17h9'" />
          <circle cx="15" cy="7" r="2" />
          <circle cx="9" cy="17" r="2" />
        </svg>
      </button>

      @if (panelOpen()) {
        <app-pc-key-panel
          class="overlay"
          (pointerdown)="holdKeyboard()"
          (click)="keepKeyboard()"
          (keydown.escape)="leavePanel()"
          [disabled]="!store.canSend()"
          [busy]="repeatBusy()"
          [moreKeys]="moreKeys()"
          [batched]="store.supportsKeyV2()"
          [switching]="switcher.active()"
          (key)="sendKey($event)"
          (keyRepeat)="sendKeyRepeat($event.key, $event.count)"
          (switchWindow)="toggleSwitcher()"
        />
      }
      @if (error(); as message) {
        <p class="toast ui-notice bad" role="alert">{{ message }}</p>
      }
    </div>
    <p id="pad-help" class="sr-only" i18n="@@pc.pad.help">
      Touchpad: deslize um dedo para mover o ponteiro do PC, toque para clicar, mantenha o dedo
      parado para arrastar, deslize dois dedos para rolar e toque com dois dedos para o botão
      direito. Enter, Esc, Tab e as outras teclas aparecem com o teclado aberto. Com um teclado
      físico, abra o Teclado e aperte Esc para ir do campo até elas.
    </p>

    @if (prefs.clickButtons()) {
      <div class="buttons" [class.beside-arrow]="besideArrow()">
        <button
          type="button"
          class="ui-btn"
          [disabled]="!store.canSend()"
          (click)="press('LEFT')"
          i18n="@@pc.pad.left"
        >
          Esquerdo
        </button>
        <button
          type="button"
          class="ui-btn"
          [attr.aria-pressed]="store.dragging()"
          [class.on]="store.dragging()"
          [disabled]="!store.canSend() && !store.dragging()"
          (click)="drag()"
          i18n="@@pc.pad.drag"
        >
          Arrastar
        </button>
        <button
          type="button"
          class="ui-btn"
          [disabled]="!store.canSend()"
          (click)="press('RIGHT')"
          i18n="@@pc.pad.right"
        >
          Direito
        </button>
      </div>
    }

    @if (typing()) {
      <!-- O que se digitou no PC nesta sessão, só na memória (pode ser uma senha). Não é região viva: o leitor de tela não
           lê cada letra em voz alta. Fica à vista o tempo todo no modo teclado (vazio, diz onde as letras vão aparecer;
           escondido, diz que está escondido). Tocar no botão de esconder não fecha o teclado do celular. -->
      <div class="echo">
        @if (prefs.showTyped()) {
          @if (echo().length > 0) {
            <!-- A linha mostra sempre o fim: o que não cabe sai pela esquerda, e a última letra fica à vista. -->
            <p class="echo-line">
              <span class="echo-track">
                @for (segment of echo(); track $index) {
                  @if (segment.kind === 'key') {
                    <span class="echo-key">{{ segment.value }}</span>
                  } @else {
                    <span class="echo-text">{{ segment.value }}</span>
                  }
                }
              </span>
            </p>
          } @else {
            <p class="echo-hint" i18n="@@pc.echo.empty">O que você digitar aparece aqui</p>
          }
        } @else {
          <p class="echo-hint" i18n="@@pc.echo.hidden">Texto escondido</p>
        }
        <button
          type="button"
          class="echo-toggle"
          [attr.aria-label]="prefs.showTyped() ? hideTypedLabel : showTypedLabel"
          [attr.aria-pressed]="prefs.showTyped()"
          (pointerdown)="holdKeyboard()"
          (click)="toggleTyped()"
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path [attr.d]="'M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12Z'" />
            <circle cx="12" cy="12" r="3" />
            @if (prefs.showTyped()) {
              <path [attr.d]="'M4 4l16 16'" />
            }
          </svg>
        </button>
      </div>
    }

    <app-pc-live-keyboard
      [disabled]="!store.canSend()"
      (typing)="typing.set($event)"
      (failed)="fail($event)"
      (escaped)="enterKeys()"
    />

    @if (typing()) {
      <!-- Only with the phone keyboard open: at rest the keys of the PC are the ones the module shell draws below. -->
      <app-pc-action-bar
        (pointerdown)="holdKeyboard()"
        (click)="keepKeyboard()"
        [disabled]="!store.canSend()"
        [typing]="typing()"
        [panelOpen]="panelOpen()"
        [panelDisabled]="switcher.active()"
        [shortcutsOpen]="shortcutsOpen()"
        [busy]="repeatBusy()"
        [batched]="store.supportsKeyV2()"
        (key)="sendKey($event)"
        (keyRepeat)="sendKeyRepeat($event.key, $event.count)"
        (keyboard)="openKeyboard()"
        (panel)="togglePanel()"
        (shortcuts)="openSheet('shortcuts')"
      />
    }

    @if (shortcutsOpen()) {
      <app-pc-shortcut-sheet (closed)="shortcutsOpen.set(false)" />
    }
    @if (settingsOpen()) {
      <app-pc-pad-settings-sheet [quick]="true" (closed)="settingsOpen.set(false)" />
    }
  `,
  styleUrl: './mouse.page.css',
})
export class MousePage {
  /** A casca do módulo dá a esta tela a altura toda que sobra (as outras abas crescem com o conteúdo). */
  readonly fillsScreen = true;

  protected readonly store = inject(PcStore);
  protected readonly prefs = inject(PcPrefs);
  private readonly armed = inject(PcArmed);
  private readonly input = inject(PcInput);
  protected readonly switcher = inject(PcSwitcher);
  /** O PC entende as teclas novas (`pc.key.v2`): o painel mostra os dígitos e o "Trocar janela". */
  protected readonly moreKeys = computed(() => this.store.supportsKey('D0'));
  private readonly route = inject(ActivatedRoute);
  private readonly queryParams = toSignal(this.route.queryParamMap, {
    initialValue: this.route.snapshot.queryParamMap,
  });
  protected readonly screenProbe = computed(
    () => this.queryParams().get('medirTela') === '1' && this.session.role() === 'owner',
  );
  private readonly probe = viewChild(PcScreenProbe);
  private readonly session = inject(SessionState);
  private readonly doc = inject(DOCUMENT);
  private readonly padRef = viewChild.required<ElementRef<HTMLElement>>('pad');
  protected readonly rings = signal<readonly Ring[]>([]);
  private ringId = 0;
  private readonly ringTimers = new Set<ReturnType<typeof setTimeout>>();
  /** Os dedos que só pararam a rolagem que seguia sozinha: o gesto os ignora até saírem. */
  private readonly swallowed = new Set<number>();
  protected readonly active = signal(false);
  protected readonly settingsOpen = signal(false);
  protected readonly panelOpen = signal(false);
  protected readonly shortcutsOpen = signal(false);
  /** O teclado do celular está aberto (o campo escondido tem o foco). */
  protected readonly typing = signal(false);
  private readonly cornerKeys = inject(PC_KEYS_DESIGN) === 'corner';
  private readonly keysOpen = inject(PcKeysOpen);
  /** The bottom keys are closed and their arrow lies over the bottom left corner (while typing they are not drawn). */
  protected readonly besideArrow = computed(
    () => this.cornerKeys && !this.typing() && !this.keysOpen.isOpen('mouse'),
  );
  private readonly keyboard = viewChild.required(PcLiveKeyboard);
  private readonly actionBar = viewChild(PcActionBar);
  private readonly keyPanel = viewChild(PcKeyPanel, { read: ElementRef<HTMLElement> });
  private readonly injector = inject(Injector);
  /** O eco do que se digitou no PC nesta sessão de digitação (vem do campo; nada guardado). */
  protected readonly echo = computed(() => this.keyboard().echo());
  protected readonly hideTypedLabel = $localize`:@@pc.echo.hide:Esconder o que digito`;
  protected readonly showTypedLabel = $localize`:@@pc.echo.show:Mostrar o que digito`;
  protected readonly error = signal<string | null>(null);
  /**
   * Um aviso por vez: o aviso de falha da casca (`store.notice`) flutua no mesmo lugar, logo acima da barra. Enquanto o
   * desta tela está à vista a casca esconde o dela (este é o mais novo), e uma falha nova da casca apaga o desta tela.
   */
  readonly toastShown = computed(() => this.error() !== null);
  /** O aviso da casca que já estava lá quando o desta tela entrou (a mesma falha, contada de outro jeito). */
  private noticeAtFail: unknown = null;
  /** Uma pressão longa apertou o botão (vale na hora, antes de a resposta do PC chegar: o iOS não vibra). */
  private readonly pressing = signal(false);
  protected readonly draggingLabel = $localize`:@@pc.pad.dragging:Arrastando`;
  protected readonly armedLabel = $localize`:@@pc.pad.armed:Teclas armadas`;
  /** O botão está apertado (ou acabou de ser apertado pelo dedo): a superfície mostra isso com força. */
  protected readonly holding = computed(() => this.pressing() || this.store.dragging());
  protected readonly armedList = computed(() =>
    PC_MODIFIERS.filter((modifier) => this.armed.armed().has(modifier)),
  );
  /** O botão e o que o último toque levou armado: os toques seguintes da sequência levam o mesmo (ver `press`). */
  private tapSequence: {
    readonly button: PadButton;
    readonly modifiers: readonly PcClickModifier[];
  } | null = null;
  /** O botão está apertado por uma pressão longa (e então é o fim do dedo que solta; o "Arrastar" é do botão). */
  private pressHold = false;
  /** O número do aperto que este dedo começou: o fim do dedo só solta esse (não um mais novo, do botão "Arrastar"). */
  private holdEpoch = 0;
  private errorTimer: ReturnType<typeof setTimeout> | undefined;

  /** Devolve `true` quando já há teclas demais sem resposta (a repetição pula a rodada em vez de empilhar). */
  private readonly keysBusy = () => this.input.pending >= MAX_KEYS_IN_FLIGHT;
  /** O mesmo para a repetição em lotes: cada pedido leva vários apertos, então só um por vez. */
  private readonly batchesBusy = () => this.input.pending >= MAX_BATCHES_IN_FLIGHT;
  /** A rodada que a barra e o painel usam: a de lotes num PC com `pc.key.v2`, a de sempre nos outros. */
  protected readonly repeatBusy = computed(() =>
    this.store.supportsKeyV2() ? this.batchesBusy : this.keysBusy,
  );

  private readonly wakeLock = new ScreenWakeLock(this.doc);

  /**
   * A rolagem que segue depois dos dedos saírem. Para num toque novo, ao esconder a página, ao sair da tela, ao trocar de conta
   * e quando o PC some: depois de o dedo sair, nada pode continuar mandando entrada sem ninguém olhar.
   */
  private readonly inertia = new ScrollInertia({
    frames: {
      request: (callback) => requestAnimationFrame(callback),
      cancel: (handle) => cancelAnimationFrame(handle),
    },
    scroll: (dx, dy, dt) => this.store.scrollPointer(dx, dy, dt),
    canRun: () => this.store.canSend() && this.doc.visibilityState !== 'hidden',
    reducedMotion: () =>
      this.doc.defaultView?.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false,
  });

  private tapReleasedAt = 0;

  private readonly gesture = new PadGesture({
    move: (dx, dy, elapsedMs) => this.store.movePointer(dx, dy, elapsedMs),
    scroll: (dx, dy, elapsedMs) => this.store.scrollPointer(dx, dy, elapsedMs),
    tap: (button, at, gapMs) => {
      this.probe()?.markTouch(this.tapReleasedAt);
      this.press(button, gapMs);
      this.showRing(button, at);
    },
    dragStart: () => this.startHold(),
    dragEnd: () => this.endHold(),
    scrollEnd: (vx, vy) => this.inertia.start(vx, vy),
    zoom: (steps) => this.store.zoomPointer(steps),
    threeFingerSwipe: (direction) => this.swipe(direction),
  });

  constructor() {
    effect(() => {
      const notice = this.store.notice();
      if (notice && notice !== this.noticeAtFail) untracked(() => this.clearError());
    });
    // O endereço antigo do teclado chega aqui com `?teclado`: onde o navegador deixa, o teclado já abre. No iOS o foco só
    // vale dentro de um toque, então a pessoa toca no botão do teclado.
    afterNextRender(() => {
      if (this.route.snapshot.queryParamMap.has('teclado')) this.keyboard().open();
    });
    // A barra do "Trocar janela" ocuparia o lugar do painel: ele fecha quando o Alt é segurado.
    effect(() => {
      if (this.switcher.active()) this.panelOpen.set(false);
    });
    // O painel de teclas abre pela barra de ações: sem ela, ninguém teria como fechá-lo.
    effect(() => {
      if (!this.typing()) this.panelOpen.set(false);
    });
    effect(() => {
      if (this.prefs.keepAwake()) this.wakeLock.start();
      else this.wakeLock.stop();
    });
    // Os ajustes de gesto valem do próximo toque em diante, sem recarregar a tela.
    effect(() =>
      this.gesture.configure({
        doubleTapDrag: this.prefs.doubleTapDrag(),
        middleClick: this.prefs.middleClick(),
        // A pinça só vale com um PC que entende o zoom: sem ele os dois dedos se comportam como sempre (rolam, ou clicam).
        pinchZoom: this.prefs.pinchZoom() && this.store.supportsZoom(),
        // Vale com qualquer PC: os três deslizes são teclas comuns (`pc.key.v1` com modificador), que todo agente entende.
        threeFingerGestures: this.prefs.threeFingerGestures(),
      }),
    );
    // Com outra conta, ou sem PC, a rolagem que seguia sozinha para.
    effect(() => {
      this.session.accountId();
      this.inertia.stop();
    });
    effect(() => {
      if (!this.store.canSend()) this.inertia.stop();
    });
    const hide = () => this.inertia.stop();
    const onVisibility = () => {
      if (this.doc.visibilityState === 'hidden') hide();
    };
    this.doc.addEventListener('visibilitychange', onVisibility);
    this.doc.defaultView?.addEventListener('pagehide', hide);
    inject(DestroyRef).onDestroy(() => {
      this.doc.removeEventListener('visibilitychange', onVisibility);
      this.doc.defaultView?.removeEventListener('pagehide', hide);
      this.inertia.stop();
      this.ringTimers.forEach((timer) => clearTimeout(timer));
      this.wakeLock.stop();
      clearTimeout(this.errorTimer);
      // Cancelar solta o que uma pressão longa segurava; o resto (o "Arrastar") o store solta aqui.
      this.gesture.cancel();
      // Largar a tela com o botão apertado deixaria o PC arrastando para sempre.
      void this.store.release({ persistent: true });
    });
  }

  /**
   * O deslize de três dedos vira um atalho do Windows: para os lados troca de janela (Alt+Tab, e Alt+Shift+Tab para a esquerda),
   * para cima mostra as janelas (Win+Tab) e para baixo a área de trabalho (Win+D). Teclas comuns, uma só vez por gesto.
   */
  private swipe(direction: SwipeDirection): void {
    tick();
    switch (direction) {
      case 'right':
        this.input.sendKey('TAB', ['ALT']);
        break;
      case 'left':
        this.input.sendKey('TAB', ['ALT', 'SHIFT']);
        break;
      case 'up':
        this.input.sendKey('TAB', ['WIN']);
        break;
      case 'down':
        this.input.sendKey('D', ['WIN']);
        break;
    }
  }

  private readonly pcStatus = inject(PcAvailability).status;

  protected label(modifier: PcModifier): string {
    return modifierLabel(modifier, this.pcStatus()?.system);
  }

  protected onDown(event: PointerEvent): void {
    if (!this.store.canSend()) return;
    // Um toque novo para a rolagem que seguia sozinha, na hora. Esse toque só a parou: não clica, não começa pressão longa e
    // não move nada (os dedos que pousarem junto com ele também). Só vale enquanto a rolagem ainda é visível: depois de ela quase
    // parar, o toque é um toque comum. O gesto seguinte, depois de todos saírem, é normal.
    const stoppedGlide = this.inertia.visible;
    this.inertia.stop();
    if (stoppedGlide || this.swallowed.size > 0) {
      this.swallowed.add(event.pointerId);
      return;
    }
    try {
      (event.currentTarget as Element).setPointerCapture?.(event.pointerId);
    } catch {
      // o ponteiro já acabou (ou não é um dedo de verdade): o gesto segue sem a captura
    }
    if (!this.prefs.hintSeen()) this.prefs.set({ hintSeen: true });
    if (!this.gesture.active) this.store.beginGesture();
    this.active.set(true);
    this.gesture.down(event.pointerId, event.clientX, event.clientY, event.timeStamp);
  }

  protected onMove(event: PointerEvent): void {
    if (this.swallowed.has(event.pointerId) || !this.active()) return;
    this.gesture.move(event.pointerId, event.clientX, event.clientY, event.timeStamp);
  }

  protected onUp(event: PointerEvent): void {
    if (this.swallowed.delete(event.pointerId)) return;
    if (!this.active()) return;
    this.tapReleasedAt = event.timeStamp;
    this.gesture.up(event.pointerId, event.timeStamp);
    if (!this.gesture.active) this.finish();
  }

  /**
   * O sistema tomou o toque (uma rolagem do navegador, uma ligação). Não se escuta `lostpointercapture`: ele também chega
   * depois de cada dedo que sai, e cancelaria o segundo dedo no meio do toque de dois dedos.
   */
  protected onCancel(): void {
    this.swallowed.clear();
    this.inertia.stop();
    this.gesture.cancel();
    this.finish();
  }

  /** Teclado: as setas movem de dez em dez pixels e Enter ou Espaço clicam. */
  protected onKey(event: KeyboardEvent): void {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      this.press('LEFT');
      return;
    }
    const steps: Record<string, [number, number]> = {
      ArrowUp: [0, -10],
      ArrowDown: [0, 10],
      ArrowLeft: [-10, 0],
      ArrowRight: [10, 0],
    };
    const step = steps[event.key];
    if (step) {
      event.preventDefault();
      this.store.movePointer(step[0], step[1], 16);
      this.store.endGesture();
    }
  }

  /**
   * Um toque. Num PC com `pc.click.v2` o Ctrl, o Shift e o Alt armados valem para ele (Ctrl+clique) e se soltam, e o segundo
   * toque de um toque duplo leva o intervalo desde o primeiro (`gapMs`). Num agente anterior o toque sai como sempre e o que
   * está armado segue armado, em vez de se perder sem efeito.
   */
  protected press(button: PadButton, gapMs?: number): void {
    tick();
    if (!this.store.supportsClickV2() || !this.store.canSend()) {
      this.tapSequence = null;
      void this.store.click(button);
      return;
    }
    const taken = this.armed.takeForClick();
    // O Ctrl armado vale para a sequência inteira (o toque duplo, o triplo): um toque que continua a anterior (leva o
    // intervalo, `gapMs`) e do mesmo botão repete o que o anterior levou, se nada novo foi armado entre eles. Um toque que
    // começa de novo (sem intervalo) começa só com o que está armado.
    const carried =
      gapMs !== undefined && this.tapSequence?.button === button ? this.tapSequence.modifiers : [];
    const modifiers = taken.length > 0 ? taken : carried;
    this.tapSequence = { button, modifiers };
    void this.store.click(button, undefined, { modifiers, gapMs });
  }

  protected drag(): void {
    tick();
    void this.store.toggleDrag();
  }

  /**
   * Uma tecla da barra, do painel ou da folha de atalhos. As teclas armadas valem para ela e se soltam. A falha aparece
   * na tela por alguns segundos.
   */
  protected sendKey(key: PcKey, modifiers: readonly PcModifier[] = []): void {
    this.keyboard().press(key, modifiers);
  }

  /**
   * Segurar uma tecla num PC que entende `pc.key.v2`: um pedido com `count` repetições (a tela manda um por rodada). Sem esse
   * suporte a repetição é a de sempre, uma tecla por vez (`sendKey`).
   */
  protected sendKeyRepeat(key: PcKey, count: number): void {
    this.keyboard().pressRepeat(key, count);
  }

  /** O painel de teclas não abre com o Alt segurado: a barra do "Trocar janela" ficaria por cima dele. */
  protected togglePanel(): void {
    if (this.switcher.active()) return;
    this.panelOpen.set(!this.panelOpen());
    // The field before the panel keeps Tab for the PC, so a physical keyboard is taken into the panel it opened.
    if (this.panelOpen() && this.keyboard().keysFocused) {
      afterNextRender(
        () => this.keyPanel()?.nativeElement.querySelector('button:not(:disabled)')?.focus(),
        { injector: this.injector },
      );
    }
  }

  /** Esc in the field: Tab goes to the PC there, so this is how a physical keyboard reaches the row of keys. */
  protected enterKeys(): void {
    this.keyboard().handOver(() => this.actionBar()?.focusFirst());
  }

  /** Esc in the panel closes it and goes back to the key that opened it. */
  protected leavePanel(): void {
    this.keyboard().handOver(() => this.actionBar()?.focusPanelKey());
    this.panelOpen.set(false);
  }

  /** The row stays while the focus moves between the field and the keys, and leaves when it goes anywhere else. */
  protected onFocusOut(event: FocusEvent): void {
    const next = event.relatedTarget;
    if (next instanceof Element && next.closest(TYPING_PARTS)) return;
    this.keyboard().leaveKeys();
  }

  /** O botão "Alt+Tab" do painel: segura o Alt e dá o primeiro Tab; com o Alt segurado, solta. */
  protected toggleSwitcher(): void {
    if (this.switcher.active()) void this.switcher.release();
    else this.switcher.begin();
  }

  /** O botão do teclado abre e fecha o teclado do celular; o foco tem de nascer neste toque (regra do iOS). */
  openKeyboard(): void {
    if (this.keyboard().active) this.keyboard().close();
    else this.keyboard().open();
  }

  /** Começo de um toque nas teclas da tela: a perda de foco que vem junto não é o sistema fechando o teclado. */
  holdKeyboard(): void {
    this.keyboard().holdFocus();
  }

  /** Uma folha por cima fica com o foco: o teclado do celular fecha, e o modo teclado acaba junto. */
  protected openSheet(sheet: 'settings' | 'shortcuts'): void {
    this.keyboard().close();
    if (sheet === 'settings') this.settingsOpen.set(true);
    else this.shortcutsOpen.set(true);
  }

  /** Esconde ou mostra o eco do que se digita. Só a escolha fica guardada; o texto nunca. */
  protected toggleTyped(): void {
    this.prefs.set({ showTyped: !this.prefs.showTyped() });
    this.keepKeyboard();
  }

  /** Tocar numa tecla da tela tira o foco do campo: no modo teclado ele volta (o teclado do celular não fecha). */
  protected keepKeyboard(): void {
    this.keyboard().restore();
  }

  /**
   * Um dedo parado apertou o botão esquerdo. Se o "Arrastar" já o segurava, ou o aperto dele ainda está saindo, o dedo não
   * assume nada: o fim do dedo não pode soltar o que não apertou.
   */
  private startHold(): void {
    if (this.store.dragging() || this.store.buttonBusy) return;
    tick(20);
    this.pressHold = true;
    this.pressing.set(true);
    const started = this.store.startDrag();
    this.holdEpoch = this.store.pressEpoch;
    void started.then((failure) => {
      // O aperto não passou: a superfície deixa de dizer que está arrastando. O `pressHold` fica: se o `UP` de segurança do
      // store também falhou, o botão pode estar apertado, e o fim do dedo ainda precisa soltar (sem botão é um não-fazer).
      if (failure) this.pressing.set(false);
    });
  }

  private endHold(): void {
    if (!this.pressHold) return;
    this.pressHold = false;
    this.pressing.set(false);
    // Um aperto mais novo (o botão "Arrastar" tocado enquanto o dedo ainda estava na tela) não é deste dedo.
    if (this.store.pressEpoch !== this.holdEpoch) return;
    void this.store.release({ persistent: true });
  }

  /** O anel do toque: aparece no ponto do dedo e some sozinho (o iOS não vibra, então é a resposta de todo toque). */
  private showRing(button: PadButton, at: PadPoint): void {
    const box = this.padRef().nativeElement.getBoundingClientRect();
    const ring: Ring = {
      id: ++this.ringId,
      x: at.x - box.left,
      y: at.y - box.top,
      kind: button === 'RIGHT' ? 'right' : button === 'MIDDLE' ? 'middle' : 'left',
    };
    this.rings.update((current) => [...current, ring]);
    const timer = setTimeout(() => {
      this.ringTimers.delete(timer);
      this.rings.update((current) => current.filter((item) => item.id !== ring.id));
    }, RING_MS);
    this.ringTimers.add(timer);
  }

  private finish(): void {
    this.active.set(false);
    this.store.endGesture();
  }

  private clearError(): void {
    clearTimeout(this.errorTimer);
    this.error.set(null);
  }

  protected fail(message: string): void {
    this.noticeAtFail = this.store.notice();
    this.error.set(message);
    clearTimeout(this.errorTimer);
    this.errorTimer = setTimeout(() => this.error.set(null), ERROR_MS);
  }
}
