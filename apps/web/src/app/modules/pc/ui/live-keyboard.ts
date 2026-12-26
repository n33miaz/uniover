import { PcAvailability } from '../../../core/modules/pc-availability';
import { DOCUMENT, NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  DestroyRef,
  ElementRef,
  afterNextRender,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { registerUnsavedWork } from '../../../core/pwa/unsaved-work';
import { PcArmed } from '../data/pc-armed';
import type { PcFailure } from '../data/pc-failure';
import { MAX_KEYS_IN_FLIGHT, PcInput, type InputKind } from '../data/pc-input';
import { PcPrefs } from '../data/pc-prefs';
import { PcStore } from '../data/pc-store';
import type { PcKey, PcLetter, PcModifier } from '../data/pc-types';
import { tick } from '../input/haptics';
import {
  PADDING_CHAR,
  fieldDiff,
  fieldState,
  isLongPaste,
  lineText,
  type FieldState,
  type TextDiff,
} from '../input/live-typing';
import { canReadPhoneText, readPhoneText } from '../input/phone-clipboard';
import { ECHO_LINGER_MS, TypedEcho, type EchoSegment } from '../input/typed-echo';
import { belowVisibleArea } from '../input/viewport-fit';
import { PressFx } from '../../../shared/ui/press-fx';
import { PcIcon } from './pc-icon';
import { PcBottomKeys, PcKeysRecall } from './pc-bottom-keys';

/**
 * O que o campo escondido guarda antes de qualquer coisa digitada: alguns espaços de largura zero. Sem eles, apagar com o
 * campo vazio não geraria evento nenhum e a tecla Backspace não chegaria ao PC. São invisíveis e não formam palavra.
 * NÃO VERIFICADO no iPhone nem no Gboard: se o Backspace com o campo vazio falhar lá, o `beforeinput` é o plano B.
 */
export const SENTINEL = PADDING_CHAR.repeat(6);

/** Abaixo disto de caracteres de preenchimento a mais, o campo é refeito quando fica em silêncio. */
const MIN_SENTINEL = 2;
/** O campo não cresce sem fim: passou disto, é refeito no próximo silêncio (o PC já tem o texto). */
const MAX_FIELD = 150;
/** The window this close to its full height again has no phone keyboard over it (px). */
const KEYBOARD_GONE_MARGIN_PX = 80;
/** A phone that never says the keyboard left gets the row of keys after this long. */
export const KEYS_AFTER_KEYBOARD_MS = 600;

/**
 * Falhas em que o texto pode ter sido digitado, ao menos em parte: o campo não o recebe de volta (não há texto guardado).
 * `failed` é a recusa do sistema do PC no meio do envio (o Windows aceita só os primeiros eventos de um lote).
 */
const UNCERTAIN_FAILURES: ReadonlySet<string> = new Set([
  'timeout',
  'network',
  'unknown',
  'failed',
  'locked',
  'elevated',
]);

/** Falhas que a tela já mostra pelo aviso de falha do `PcStore` (o motivo); as outras o campo mostra. */
const NOTED_FAILURES: ReadonlySet<string> = new Set([
  'timeout',
  'network',
  'unknown',
  'failed',
  'locked',
  'elevated',
  'session',
  'forbidden',
  'rate-limited',
  'invalid',
  'not-found',
  'reconnecting',
]);

/**
 * A digitação ao vivo: um campo escondido que recebe o teclado do celular, e cada mudança dele vai ao PC na hora, sem
 * botão de enviar. O campo não mostra nada e nada é guardado (pode ser uma senha): o eco do que se digitou (`echo`) vive só
 * na memória, só no modo teclado, e a tela decide se o mostra. Cada mudança vira "apagar n, digitar o resto" por pontos de
 * código; enquanto um pedido está em voo o que se digita se junta num só (`LiveTyper`). Enter e Tab saem como tecla, nunca
 * como texto. Toda tecla da tela (barra de ações, painel, atalhos) passa por aqui também, para nunca ultrapassar o texto
 * digitado antes dela. O campo recebe o foco no toque do botão do teclado (no iOS o teclado só abre dentro do toque).
 */
@Component({
  selector: 'app-pc-live-keyboard',
  imports: [NgTemplateOutlet, PcBottomKeys, PcIcon, PressFx],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <!-- O que se digitou no PC nesta sessão, só na memória (pode ser uma senha), com o cursor no fim; sai pouco depois da
      última tecla. O leitor de tela não lê o texto (o campo já fala com ele). -->
    @if (floating()) {
      @if (lingering() && prefs.showTyped()) {
        <div
          class="echo floating"
          aria-hidden="true"
          [class.with-paste]="canRead"
          [style.--covered.px]="covered()"
        >
          <ng-container [ngTemplateOutlet]="line" />
        </div>
      }
      @if (typingMode() && keysArrow()) {
        <!-- The arrow of the bottom keys, which are away while the phone types, in its own place above the keyboard. -->
        <div class="keys-back" [style.--covered.px]="covered()" (pointerdown)="holdForKeys($event)">
          <app-pc-bottom-keys
            [arrowOnly]="true"
            [collapsible]="true"
            [collapsed]="true"
            [keys]="[]"
            (called)="callKeys()"
          />
        </div>
      }
      @if (typingMode()) {
        <!-- Apart from the line, which is only there for a moment after each key: this one stays, in one place. -->
        <ng-container [ngTemplateOutlet]="paste" />
      }
    } @else if (typingMode()) {
      <!-- No Mouse a fileira fica à vista o tempo todo no modo teclado (vazia, diz onde as letras vão aparecer; escondida, diz
        que está escondida). Tocar no botão de esconder não fecha o teclado do celular. -->
      <div class="echo">
        @if (!prefs.showTyped()) {
          <p class="echo-hint" i18n="@@pc.echo.hidden">Texto escondido</p>
        } @else if (lingering() && echo().length > 0) {
          <ng-container [ngTemplateOutlet]="line" />
        } @else {
          <p class="echo-hint" i18n="@@pc.echo.empty">O que você digitar aparece aqui</p>
        }
        <ng-container [ngTemplateOutlet]="paste" />
        <button
          type="button"
          class="echo-toggle"
          appPressFx
          [pressHoldMs]="0"
          [attr.aria-label]="prefs.showTyped() ? hideTypedLabel : showTypedLabel"
          [attr.aria-pressed]="prefs.showTyped()"
          (pointerdown)="holdFocus()"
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
    <!-- Depois do botão do eco: do campo, Shift+Tab chega nele, e das teclas da tela volta ao campo. -->
    <!-- O texto vai ao PC enquanto é digitado e o campo fica sempre na tela: o que sobra nele já chegou e não conta como
      trabalho (data-live-work="off"). O que ainda não saiu conta pela fila (PcInput) e pela composição em curso. -->
    <textarea
      #field
      rows="1"
      class="field"
      [attr.data-live-work]="'off'"
      autocomplete="off"
      [attr.autocapitalize]="'off'"
      [attr.autocorrect]="'off'"
      spellcheck="false"
      [attr.enterkeyhint]="'enter'"
      aria-label="Digitar no PC"
      i18n-aria-label="@@pc.live.field"
      [disabled]="disabled()"
      (input)="onInput($event)"
      (keydown)="onKeydown($event)"
      (beforeinput)="onBeforeInput($event)"
      (compositionstart)="composing = true"
      (compositionend)="onCompositionEnd()"
      (focus)="onFocus()"
      (blur)="onBlur()"
    ></textarea>
    <ng-template #paste>
      @if (canRead) {
        <!-- The field takes no touch, so the paste menu of the phone does not open on it: this is the way to paste here. -->
        <button
          type="button"
          class="echo-paste"
          [class.floating]="floating()"
          [style.--covered.px]="covered()"
          appPressFx
          [disabled]="disabled()"
          aria-label="Colar no PC"
          i18n-aria-label="@@pc.live.paste"
          (pointerdown)="holdFocus()"
          (click)="pasteFromPhone()"
        >
          <app-pc-icon name="clipboard" />
        </button>
      }
    </ng-template>
    <ng-template #line>
      <!-- A linha mostra sempre o fim: o que não cabe sai pela esquerda, e a última letra fica à vista. -->
      <p class="echo-line" aria-hidden="true">
        <span class="echo-track">
          @for (segment of echo(); track $index) {
            @if (segment.kind === 'key') {
              <span class="echo-key">{{ segment.value }}</span>
            } @else {
              <span class="echo-text">{{ segment.value }}</span>
            }
          }
          <span class="echo-caret"></span>
        </span>
      </p>
    </ng-template>
  `,
  styleUrls: ['./press-light.css', './live-keyboard.css'],
})
export class PcLiveKeyboard {
  private readonly store = inject(PcStore);
  private readonly input = inject(PcInput);
  private readonly armed = inject(PcArmed);
  private readonly field = viewChild.required<ElementRef<HTMLTextAreaElement>>('field');

  readonly disabled = input(false);
  /** The echo floats at the bottom of the area, above the keys and the phone keyboard (the PC screen), instead of being a row of the page (the mouse). */
  readonly floating = input(false);
  /** Floating and typing: the arrow that leaves the keyboard for the row of keys at the bottom. */
  readonly keysArrow = input(false);
  /** O modo teclado ligou ou desligou (o botão do teclado abriu ou fechou o campo). */
  readonly typing = output<boolean>();
  /**
   * Um aviso para a tela mostrar por um instante. Só o que o aviso de falha da tela não diz: a falha em si (o motivo) já está
   * lá; aqui entra "parte do texto pode não ter chegado" ou "não foi enviado".
   */
  readonly failed = output<string>();
  /** Esc on a physical keyboard: the person wants to leave the field, where Tab goes to the PC, for the on-screen keys. */
  readonly escaped = output<void>();

  protected composing = false;
  private readonly doc = inject(DOCUMENT);
  /**
   * O modo teclado: ligado pelo botão do teclado e desligado por ele, ou quando o sistema fecha o teclado (voltar do
   * Android, "Concluído" do iOS) ou o foco vai para outro lugar. Tocar nas teclas da tela tira o foco do campo por um
   * instante (ver `holdFocus`) e não conta.
   */
  protected readonly typingMode = signal(false);
  private get wanted(): boolean {
    return untracked(this.typingMode);
  }
  private set wanted(on: boolean) {
    this.typingMode.set(on);
  }
  /**
   * Um toque nas teclas da tela está em curso (do `pointerdown` ao fim do toque ou ao clique): a perda de foco que vem junto
   * não é o sistema. Segurar Apagar ou uma seta por muito tempo não pode fechar o teclado.
   */
  private holding = false;
  /** Esc took the focus to the on-screen keys: the mode stays on, and using a key does not pull the focus back. */
  private handedOver = false;
  /** Pediram para recomeçar o campo durante uma composição: espera o fim dela (recomeçar no meio a corromperia). */
  private resetPending = false;
  /** A largura da janela na última medida (mudou: o aparelho girou). */
  private lastWidth = 0;
  /** A maior altura da janela vista sem o teclado: a base para saber que o teclado do sistema abriu e fechou. */
  private fullHeight = 0;
  /** A janela já encolheu com o teclado aberto: a próxima volta ao tamanho cheio é o sistema fechando o teclado. */
  private shrunk = false;
  /** Quando foi o último Backspace do teclado do celular (a repetição de segurar usa o mesmo freio da barra). */
  private lastPhoneBackspace = 0;
  /** A long insertion of the keyboard waiting for the browser to finish it (see `holdPaste`). */
  private pasteDue: ReturnType<typeof setTimeout> | undefined;
  /** O que o campo mostrava na última vez que o PC foi posto em dia: a base da próxima diferença. */
  private mirror: FieldState = fieldState(SENTINEL);
  /** O valor do campo logo depois (para desfazer uma letra que virou atalho). */
  private lastValue = SENTINEL;
  /**
   * O que se digitou no PC nesta sessão de digitação, só para a tela mostrar. Só na memória (o campo do PC pode ser uma senha):
   * não vai a armazenamento nem a registro, e se esvazia ao abrir e ao fechar o teclado.
   */
  private readonly pcStatus = inject(PcAvailability).status;
  private readonly typedEcho = new TypedEcho(() => this.pcStatus()?.system);
  private readonly echoView = signal<readonly EchoSegment[]>([]);
  /** O eco para a tela: o fim do que se digitou, em trechos (texto e teclas). */
  readonly echo = this.echoView.asReadonly();
  protected readonly prefs = inject(PcPrefs);
  /** Something was typed a moment ago: the echo is on show. */
  protected readonly lingering = signal(false);
  private lingerTimer: ReturnType<typeof setTimeout> | undefined;
  /** How much of the area the echo floats over is behind the phone keyboard now (px). */
  protected readonly covered = signal(0);
  protected readonly canRead = canReadPhoneText();
  protected readonly hideTypedLabel = $localize`:@@pc.echo.hide:Esconder o que digito`;
  protected readonly showTypedLabel = $localize`:@@pc.echo.show:Mostrar o que digito`;

  private readonly keysRecall = inject(PcKeysRecall);
  /** Stops waiting for the keyboard to leave before the keys are asked for. */
  private stopKeysWait: (() => void) | null = null;

  private readonly maybeLost = $localize`:@@pc.live.maybe-lost:Parte do texto pode não ter chegado.`;
  private readonly notSent = $localize`:@@pc.live.not-sent:O texto não foi enviado.`;

  private readonly unreadable = $localize`:@@pc.live.paste-refused:Não foi possível ler o que foi copiado. Toque de novo e permita a leitura.`;
  private readonly nothingCopied = $localize`:@@pc.clipboard.paste-empty:Nada copiado no celular.`;

  constructor() {
    afterNextRender(() => this.reset());
    // Um ditado longo espera o valor final para ser colado de uma vez: até lá o texto só existe no campo.
    registerUnsavedWork(
      () =>
        this.composing && fieldState(this.field().nativeElement.value).typed !== this.mirror.typed,
      'live',
    );
    // Sem PC o campo desliga e o teclado fecha: o modo teclado acaba.
    effect(() => {
      if (this.disabled() && this.wanted) {
        this.wanted = false;
        this.handedOver = false;
        this.clearEcho();
        this.typing.emit(false);
      }
    });
    // The page takes its new height a frame after the keyboard moves (or a notice enters, or the phone turns), so what was
    // measured in the event is old by then. The line is out of the flow: moving it never resizes the area, so no loop.
    const view = inject(ChangeDetectorRef);
    effect((onCleanup) => {
      if (!this.typingMode() || !this.floating() || typeof ResizeObserver !== 'function') return;
      const area = this.field().nativeElement.offsetParent;
      if (!area) return;
      const observer = new ResizeObserver(() => {
        this.measureCovered();
        // Still before the paint: left to the next check, the line would jump up for a frame.
        view.detectChanges();
      });
      observer.observe(area);
      onCleanup(() => observer.disconnect());
    });
    // A fila é do app, não desta tela: o que ainda não saiu segue saindo ao trocar de aba. Aqui só se ouve falha e silêncio.
    const stopFailure = this.input.onFailure((failure, kind, dropped) =>
      this.onFailure(failure, kind, dropped),
    );
    const stopIdle = this.input.onIdle(() => this.refill());
    // Um atalho (ou uma tecla com modificador) mexeu no texto do PC por fora: o campo recomeça do que o PC tem.
    const stopDiverge = this.input.onDiverge(() => this.reset());
    const viewport = this.doc.defaultView?.visualViewport ?? null;
    this.fullHeight = viewport?.height ?? 0;
    const onViewport = () => this.watchViewport(viewport!.height);
    const onCovered = () => this.measureCovered();
    viewport?.addEventListener('resize', onViewport);
    viewport?.addEventListener('resize', onCovered);
    viewport?.addEventListener('scroll', onCovered);
    const win = this.doc.defaultView;
    this.lastWidth = win?.innerWidth ?? 0;
    // Girar o aparelho muda a altura "cheia": a base é medida de novo (a janela cresce ou encolhe sem teclado nenhum).
    let rotation: ReturnType<typeof setTimeout> | undefined;
    const onResize = () => {
      if ((win?.innerWidth ?? 0) !== this.lastWidth) this.recalibrate();
    };
    const onRotate = () => {
      clearTimeout(rotation);
      rotation = setTimeout(() => this.recalibrate(), 350);
    };
    win?.addEventListener('resize', onResize);
    win?.addEventListener('orientationchange', onRotate);
    inject(DestroyRef).onDestroy(() => {
      stopFailure();
      stopIdle();
      stopDiverge();
      viewport?.removeEventListener('resize', onViewport);
      viewport?.removeEventListener('resize', onCovered);
      viewport?.removeEventListener('scroll', onCovered);
      clearTimeout(this.lingerTimer);
      win?.removeEventListener('resize', onResize);
      win?.removeEventListener('orientationchange', onRotate);
      clearTimeout(rotation);
      this.releaseHold();
      this.cancelKeysWait();
      this.flushPaste();
    });
  }

  /** O modo teclado está ligado (o botão do teclado aparece apertado). */
  get active(): boolean {
    return this.wanted;
  }

  /**
   * Chamar no começo de um toque nas teclas da tela: a perda de foco que vem junto não é o sistema fechando o teclado, e o
   * foco volta no clique (`restore`). Vale até o toque terminar (soltar ou cancelar) ou o clique, e não por um tempo fixo.
   */
  holdFocus(): void {
    this.handedOver = false;
    if (this.holding) return;
    this.holding = true;
    const win = this.doc.defaultView;
    const end = () => {
      win?.removeEventListener('pointerup', end, true);
      win?.removeEventListener('pointercancel', end, true);
      // O clique vem logo depois de soltar: ele devolve o foco antes de a proteção acabar.
      setTimeout(() => this.releaseHold(), 0);
    };
    this.stopHolding = end;
    win?.addEventListener('pointerup', end, true);
    win?.addEventListener('pointercancel', end, true);
  }

  private stopHolding: (() => void) | null = null;

  private releaseHold(): void {
    this.holding = false;
    const win = this.doc.defaultView;
    if (this.stopHolding) {
      win?.removeEventListener('pointerup', this.stopHolding, true);
      win?.removeEventListener('pointercancel', this.stopHolding, true);
    }
    this.stopHolding = null;
  }

  /** Teclas pedidas e ainda sem resposta (a repetição de apagar e das setas espera por este número). */
  get pending(): number {
    return this.input.pending;
  }

  /** O teclado do celular está aberto agora (o campo tem o foco). */
  get focused(): boolean {
    const field = this.field().nativeElement;
    return field.ownerDocument.activeElement === field;
  }

  /** Abre o teclado do celular. Chamar dentro do manipulador do toque (no iOS, fora dele o teclado não abre). */
  open(): void {
    this.cancelKeysWait();
    if (!this.wanted) {
      this.wanted = true;
      this.shrunk = false;
      this.clearEcho();
      this.typing.emit(true);
    }
    this.field().nativeElement.focus();
  }

  close(): void {
    this.endMode();
    this.field().nativeElement.blur();
  }

  /** The finger landed on the arrow: the field keeps the focus until the tap is whole. */
  protected holdForKeys(event: Event): void {
    event.preventDefault();
    this.holdFocus();
  }

  /** Closes the phone keyboard and asks for the row of keys once it is gone, so that the image does not jump. */
  protected callKeys(): void {
    // Read before closing: with the mode off, every resize is taken as the new full height.
    const full = this.fullHeight;
    this.releaseHold();
    this.close();
    this.cancelKeysWait();
    const viewport = this.doc.defaultView?.visualViewport;
    const gone = () => !viewport || viewport.height >= full - KEYBOARD_GONE_MARGIN_PX;
    if (gone()) {
      this.keysRecall.ask();
      return;
    }
    const ask = () => {
      this.cancelKeysWait();
      this.keysRecall.ask();
    };
    const onResize = () => {
      if (gone()) ask();
    };
    const timer = setTimeout(ask, KEYS_AFTER_KEYBOARD_MS);
    viewport!.addEventListener('resize', onResize);
    this.stopKeysWait = () => {
      clearTimeout(timer);
      viewport!.removeEventListener('resize', onResize);
    };
  }

  private cancelKeysWait(): void {
    this.stopKeysWait?.();
    this.stopKeysWait = null;
  }

  /**
   * Tocar numa tecla da tela tira o foco do campo (e fecha o teclado do celular). No modo teclado, o foco volta já, no
   * mesmo toque, e o teclado segue aberto para a pessoa continuar digitando.
   */
  restore(): void {
    if (this.wanted && !this.focused && !this.handedOver) this.field().nativeElement.focus();
    // O clique é o fim do toque nas teclas da tela.
    this.releaseHold();
  }

  /** A physical keyboard is using the on-screen keys (see `handOver`). */
  get keysFocused(): boolean {
    return this.handedOver;
  }

  /** Runs `focusKeys`, which takes the focus to the on-screen keys, without ending the mode. */
  handOver(focusKeys: () => void): void {
    if (!this.wanted) return;
    this.handedOver = true;
    focusKeys();
    if (this.focused) this.handedOver = false;
  }

  /** The focus left the on-screen keys for somewhere other than the field: the mode ends, as when the field loses it. */
  leaveKeys(): void {
    if (this.handedOver && !this.holding) this.endMode();
  }

  /**
   * Uma tecla da tela. As armadas valem para ela e se soltam. Apagar com texto no campo tira também o último ponto de
   * código do campo (o campo e o PC seguem iguais); Enter e Tab recomeçam o campo.
   */
  press(key: PcKey, extra: readonly PcModifier[] = []): void {
    if (!this.store.canSend()) return;
    tick();
    this.flushPaste();
    const modifiers = this.armed.take(extra);
    if (key === 'BACKSPACE' && modifiers.length === 0) this.dropLast();
    // Enter e Tab, e qualquer tecla com modificador (Ctrl+Z, Ctrl+Backspace...), mexem no texto do PC por fora do campo.
    else if (key === 'ENTER' || key === 'TAB' || modifiers.length > 0) this.reset();
    this.input.sendKey(key, modifiers);
    this.recordEcho((echo) => echo.key(key, modifiers));
  }

  /**
   * `count` apertos de uma tecla da tela num pedido só (segurar apagar ou uma seta num PC que entende `pc.key.v2`). Apagar tira
   * do campo `count` pontos de código, para o campo e o PC seguirem iguais. Sem vibração: o toque que começou já vibrou.
   */
  pressRepeat(key: PcKey, count: number): void {
    if (!this.store.canSend()) return;
    this.flushPaste();
    const modifiers = this.armed.take();
    if (key === 'BACKSPACE' && modifiers.length === 0) {
      for (let erased = 0; erased < count; erased++) this.dropLast();
    } else if (modifiers.length > 0) this.reset();
    this.input.sendKeyRepeat(key, count, modifiers);
    this.recordEcho((echo) => echo.repeat(key, count, modifiers));
  }

  /**
   * O Backspace do teclado do celular: o mesmo da tecla da barra (as armadas valem para ele; com modificador o campo
   * recomeça). Segurar repete, e a repetição pula a rodada com teclas demais sem resposta, como na barra.
   */
  private phoneBackspace(repeating: boolean): void {
    const now = Date.now();
    const rapid = repeating || now - this.lastPhoneBackspace < 200;
    this.lastPhoneBackspace = now;
    if (rapid && this.input.pending >= MAX_KEYS_IN_FLIGHT) return;
    if (!this.store.canSend()) return;
    tick();
    const modifiers = this.armed.take();
    this.input.sendKey('BACKSPACE', modifiers);
    this.recordEcho((echo) => echo.key('BACKSPACE', modifiers));
    if (modifiers.length > 0) this.reset();
  }

  /** O modo teclado acaba (o botão do teclado volta ao normal). */
  private endMode(): void {
    if (!this.wanted) return;
    this.flushPaste();
    this.wanted = false;
    this.handedOver = false;
    this.clearEcho();
    this.typing.emit(false);
  }

  /** Anota no eco o que acabou de ir ao PC, só no modo teclado (é a sessão de digitação que a tela mostra). */
  private recordEcho(apply: (echo: TypedEcho) => void): void {
    if (!this.wanted) return;
    apply(this.typedEcho);
    this.echoView.set(this.typedEcho.view());
    this.measureCovered();
    this.lingering.set(true);
    clearTimeout(this.lingerTimer);
    this.lingerTimer = setTimeout(() => this.lingering.set(false), ECHO_LINGER_MS);
  }

  private measureCovered(): void {
    const win = this.doc.defaultView;
    if (!win || !this.wanted || !this.floating()) return;
    const area = this.field().nativeElement.offsetParent?.getBoundingClientRect();
    const visibleBottom = win.innerHeight - belowVisibleArea(win);
    this.covered.set(area ? Math.max(0, Math.ceil(area.bottom - visibleBottom)) : 0);
  }

  /**
   * Pastes on the PC, in one tap, what was copied on this phone: by the clipboard of the PC and the paste keys, or typed on a PC
   * without it. The read comes before anything else (see `readPhoneText`), and the phone keyboard stays open.
   */
  protected async pasteFromPhone(): Promise<void> {
    tick();
    const read = readPhoneText();
    this.restore();
    const text = await read;
    // The keyboard was closed, or the PC left, while the phone asked for permission.
    if (!this.wanted || !this.store.canSend()) return;
    if (text === null) this.failed.emit(this.unreadable);
    else if (text === '') this.failed.emit(this.nothingCopied);
    else {
      const diff = { erase: 0, insert: text };
      this.armed.clear();
      this.input.paste(diff);
      this.recordEcho((echo) => echo.edit(diff));
      this.reset();
    }
  }

  /** Esconde ou mostra o eco do que se digita. Só a escolha fica guardada; o texto nunca. */
  protected toggleTyped(): void {
    this.prefs.set({ showTyped: !this.prefs.showTyped() });
    this.restore();
  }

  private clearEcho(): void {
    clearTimeout(this.lingerTimer);
    this.lingering.set(false);
    this.typedEcho.clear();
    this.echoView.set(this.typedEcho.view());
  }

  /** A janela encolheu (o teclado do sistema abriu) e voltou ao tamanho cheio (o sistema o fechou): o modo teclado acaba. */
  private watchViewport(height: number): void {
    if (!this.wanted) {
      this.fullHeight = height;
      return;
    }
    if (height < this.fullHeight - 120) {
      this.shrunk = true;
    } else if (
      (this.shrunk && height >= this.fullHeight - KEYBOARD_GONE_MARGIN_PX) ||
      // A base ficou baixa (o aparelho girou com o teclado aberto) e a janela cresceu: o teclado fechou.
      height > this.fullHeight + 120
    ) {
      this.shrunk = false;
      this.fullHeight = height;
      this.endMode();
      this.field().nativeElement.blur();
    }
  }

  /** O aparelho girou (ou a janela mudou de largura): a altura "cheia" de antes não vale mais. */
  private recalibrate(): void {
    const win = this.doc.defaultView;
    if (!win) return;
    this.lastWidth = win.innerWidth;
    this.shrunk = false;
    const viewport = win.visualViewport;
    // Sem teclado, a base é a altura de agora; com ele aberto, a maior das duas que o navegador informa.
    this.fullHeight = this.wanted
      ? Math.max(viewport?.height ?? 0, win.innerHeight)
      : (viewport?.height ?? win.innerHeight);
  }

  /**
   * O envio falhou: sem texto guardado para devolver, o campo recomeça do que o PC tem. A tela é avisada do que o aviso de
   * falha dela não diz (o motivo já está lá).
   */
  private onFailure(failure: PcFailure, kind: InputKind, droppedEdits: boolean): void {
    // Falhou uma tecla e o que se digitou depois dela foi descartado: o PC não tem esse texto, então o campo recomeça igual.
    if (kind === 'edit' || droppedEdits) this.reset();
    // O eco não pode seguir mostrando como digitado o que talvez não chegou.
    this.recordEcho((echo) => echo.failed());
    if (failure.kind === 'cancelled' || (droppedEdits && kind === 'key')) {
      this.failed.emit(this.notSent);
    } else if (kind === 'edit' && UNCERTAIN_FAILURES.has(failure.kind)) {
      this.failed.emit(this.maybeLost);
    } else if (!NOTED_FAILURES.has(failure.kind)) this.failed.emit(failure.message);
  }

  protected onInput(event?: Event, compositionEnded = false): void {
    const input = event as InputEvent | undefined;
    const composing =
      this.composing || input?.isComposing || input?.inputType === 'insertCompositionText';
    const field = this.field().nativeElement;
    const { diff, after } = fieldDiff(this.mirror, field.value, !composing);
    const nextMirror =
      composing && !compositionEnded ? { ...after, padding: this.mirror.padding } : after;
    if (this.resetPending || (diff.erase === 0 && diff.insert === '')) {
      this.mirror = nextMirror;
      this.lastValue = field.value;
      return;
    }
    const armed = this.armed.armed();
    // Com uma tecla armada, uma letra sozinha é o atalho (Ctrl armado e "c" é Ctrl+C), não texto: sai como tecla e some do campo.
    if (
      !composing &&
      input?.inputType !== 'insertFromPaste' &&
      input?.inputType !== 'insertReplacementText' &&
      input !== undefined &&
      armed.size > 0 &&
      diff.erase === 0 &&
      /^[a-z]$/i.test(diff.insert)
    ) {
      field.value = this.lastValue;
      const letter = diff.insert.toUpperCase() as PcLetter;
      const modifiers = this.armed.take();
      this.input.sendKey(letter, modifiers);
      this.recordEcho((echo) => echo.key(letter, modifiers));
      // Ctrl+A, Ctrl+V, Ctrl+Z...: o texto do PC mudou por fora do campo.
      this.reset();
      return;
    }
    // Apagar com uma tecla armada (Ctrl+Backspace) é a tecla da barra: sai como tecla com o modificador, não como texto.
    if (!composing && armed.size > 0 && diff.insert === '' && diff.erase > 0) {
      this.phoneBackspace(false);
      return;
    }
    // Modificador não vale para texto: qualquer outro texto vai inteiro e as armadas se soltam do mesmo jeito.
    this.armed.clear();
    // Em composição, o ditado pode revisar a frase inteira. Uma diferença longa que cabe na área de transferência
    // espera o valor final para fazer uma única colagem.
    if (isLongPaste(diff.insert) && this.input.canPaste(lineText(diff.insert))) {
      if (this.composing && !compositionEnded) return;
      if (input?.inputType === 'insertText' || this.pasteDue !== undefined) this.holdPaste();
      else this.paste(diff);
      return;
    }
    this.mirror = nextMirror;
    this.lastValue = field.value;
    this.input.edit(diff);
    this.recordEcho((echo) => echo.edit(diff));
  }

  private paste(diff: TextDiff): void {
    this.input.paste(diff);
    this.recordEcho((echo) => echo.edit(diff));
    this.reset();
  }

  /**
   * WebKit inserts a text with line breaks in steps, each with its own `input` event, all in one task. Clearing the field on
   * the first one loses the rest, so the paste waits for the next task and takes all of it.
   */
  private holdPaste(): void {
    this.pasteDue ??= setTimeout(() => this.flushPaste(), 0);
  }

  private flushPaste(): void {
    if (this.pasteDue === undefined) return;
    clearTimeout(this.pasteDue);
    this.pasteDue = undefined;
    this.paste(fieldDiff(this.mirror, this.field().nativeElement.value).diff);
  }

  protected onKeydown(event: KeyboardEvent): void {
    // Durante a composição (predição do teclado do celular) as teclas são do teclado, não do PC.
    if (this.composing || event.isComposing || event.keyCode === 229) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      this.press('ENTER');
    } else if (event.key === 'Tab') {
      event.preventDefault();
      this.press('TAB');
    } else if (event.key === 'Escape') {
      this.escaped.emit();
    } else if (event.key === 'Backspace' && this.caretAtStart()) {
      event.preventDefault();
      this.phoneBackspace(event.repeat);
    }
  }

  /** Teclados de celular nem sempre mandam `keydown` com o nome da tecla: o `beforeinput` cobre Enter e apagar com o campo vazio. */
  protected onBeforeInput(event: Event): void {
    const { inputType: type, isComposing } = event as InputEvent;
    if (
      (type === 'insertLineBreak' || type === 'insertParagraph') &&
      // A break inside an insertion still on its way is part of that text, not the Enter key.
      this.pasteDue === undefined &&
      !isComposing &&
      !this.composing
    ) {
      event.preventDefault();
      this.press('ENTER');
    } else if (
      type === 'deleteContentBackward' &&
      !isComposing &&
      !this.composing &&
      this.caretAtStart()
    ) {
      event.preventDefault();
      this.phoneBackspace(false);
    }
  }

  /**
   * O campo ganhou o foco: o teclado do celular está aberto. Se o foco chegar por outro caminho que não o botão do teclado
   * (NÃO VERIFICADO: o iPhone pode devolvê-lo ao campo ao voltar para o app), o modo teclado liga do mesmo jeito: com o
   * teclado aberto o que se digita vai ao PC e tem de aparecer no eco.
   */
  protected onFocus(): void {
    this.cancelKeysWait();
    this.handedOver = false;
    if (!this.wanted && !this.disabled()) {
      this.wanted = true;
      this.shrunk = false;
      this.clearEcho();
      this.typing.emit(true);
    }
    this.reset();
  }

  /**
   * O foco saiu do campo: se não foi um toque nas teclas da tela, o teclado do celular foi fechado (ou o foco foi para outro
   * lugar). Uma composição não sobrevive à perda de foco, mesmo se o navegador não avisar o fim dela: sem isto o campo
   * ficaria esperando um fim que não vem e descartaria tudo o que se digitasse depois.
   */
  protected onBlur(): void {
    if (this.composing) {
      this.composing = false;
      // Com um recomeço pendente (o envio falhou), o espelho ainda tem o texto da composição: um fim ou input tardio
      // continua descartado até o recomeço rodar, que roda mesmo que o fim da composição nunca chegue.
      if (this.resetPending) this.deferReset();
    }
    if (this.wanted && !this.holding && !this.handedOver) this.endMode();
  }

  private caretAtStart(): boolean {
    const field = this.field().nativeElement;
    return field.selectionStart === 0 && field.selectionEnd === 0;
  }

  /** Tira do campo o último caractere digitado (ou, sem texto, um de preenchimento), como o Backspace da tela fez no PC. */
  private dropLast(): void {
    const points = Array.from(this.field().nativeElement.value);
    let index = points.length - 1;
    while (index >= 0 && points[index] === PADDING_CHAR) index--;
    // Sem texto digitado, o que sai é um caractere de preenchimento.
    if (index < 0) index = points.length - 1;
    if (index < 0) return;
    points.splice(index, 1);
    this.setValue(points.join(''));
  }

  /**
   * O campo volta ao preenchimento e à base que o PC tem. Durante uma composição (o teclado do celular montando uma palavra)
   * espera o fim dela: trocar o valor no meio a estragaria.
   */
  private reset(): void {
    if (this.composing) {
      this.resetPending = true;
      return;
    }
    this.resetPending = false;
    this.setValue(SENTINEL);
  }

  protected onCompositionEnd(): void {
    // O valor final pode trazer uma autocorreção, mesmo sem outro evento de input.
    this.onInput(undefined, true);
    this.composing = false;
    if (this.resetPending) this.deferReset();
  }

  /** Um último input pode chegar depois do fim da composição: o recomeço fica pendente para descartar esse evento também. */
  private deferReset(): void {
    setTimeout(() => {
      if (this.resetPending && !this.composing) this.reset();
    }, 0);
  }

  private setValue(value: string): void {
    const field = this.field().nativeElement;
    field.value = value;
    this.mirror = fieldState(value);
    this.lastValue = value;
    field.setSelectionRange?.(value.length, value.length);
  }

  /** Em silêncio (nada na fila): se o preenchimento acabou ou o campo cresceu demais, ele é refeito. */
  private refill(): void {
    if (this.composing) return;
    const value = this.field().nativeElement.value;
    if (value === SENTINEL) return;
    if (fieldState(value).padding >= MIN_SENTINEL && Array.from(value).length <= MAX_FIELD) return;
    this.reset();
  }
}
