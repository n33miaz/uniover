import {
  Component,
  DestroyRef,
  ElementRef,
  computed,
  effect,
  inject,
  linkedSignal,
  output,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { DOCUMENT } from '@angular/common';
import { registerUnsavedWork } from '../../../core/pwa/unsaved-work';
import { TvIcon } from '../../../shared/ui/tv-icon';
import { LiveTextSync, fitText } from '../data/live-text';
import { FullTextSender } from '../data/live-text-sender';
import { TV_CONFIG } from '../data/tv-config';
import { TEXT_FIELD_CLOSED_CODE } from '../data/tv-errors';
import { TV_TEXT_MAX, TvStore } from '../data/tv-store';

/** O que a borda do campo diz: nada, um envio demorado, o texto na TV ou o texto que não chega. */
type BarState = 'calm' | 'busy' | 'sent' | 'trouble';

/** O pedido de fechar do sistema (o Voltar do Android), onde o navegador o entrega. */
type CloseWatcherType = new () => { onclose: (() => void) | null; destroy(): void };

/**
 * O Teclado: uma barra pequena por cima do cabeçalho, com um campo que espelha em tempo real o campo aberto na TV. Não é
 * modal: as teclas do controle seguem valendo com ela aberta. Não há "Enviar" nem texto em volta do campo: a borda dele
 * diz o estado, e só o leitor de tela ouve uma frase curta. O ritmo, as novas tentativas e a forma de mandar o texto
 * ficam na {@link LiveTextSync} e no {@link FullTextSender}.
 *
 * O valor do campo depois de cada evento é a única fonte: nunca a tecla, nem a ordem dos eventos de composição. O campo não
 * limpa sozinho, porque é o espelho do da TV; "Limpar" esvazia os dois. Quem abre a barra chama `focus` dentro do toque
 * (no iOS o teclado do aparelho só abre assim) e quem a fecha devolve o foco; o que faltava enviar sai ao destruí-la.
 */
@Component({
  selector: 'app-tv-keyboard',
  imports: [TvIcon],
  templateUrl: './keyboard-panel.html',
  styleUrl: './keyboard-panel.css',
  host: {
    '[style.translate]': "'0 ' + viewTop() + 'px'",
    '(document:keydown.escape)': 'onEscape($event)',
  },
})
export class KeyboardPanel {
  private readonly store = inject(TvStore);
  private readonly config = inject(TV_CONFIG);
  private readonly doc = inject(DOCUMENT);
  private readonly field = viewChild.required<ElementRef<HTMLInputElement>>('field');

  /** Pediram para fechar. */
  readonly done = output<void>();

  private readonly sync = new LiveTextSync({
    tailMs: this.config.textTailMs,
    maxRequests: this.config.textMaxRequests,
    windowMs: this.config.textWindowMs,
    retryMs: this.config.textRetryMs,
    sender: new FullTextSender(this.store),
  });
  protected readonly text = signal('');
  private composing = false;

  private readonly target = computed<BarState>(() => {
    if (this.sync.failure() || !this.store.canSend()) return 'trouble';
    const status = this.sync.status();
    if (status === 'sending') return 'busy';
    return status === 'sent' && this.text() !== '' ? 'sent' : 'calm';
  });
  /** O `target` sem os estados que duram só um instante: a borda não pisca a cada letra. */
  protected readonly state = signal<BarState>('calm');
  /** A frase do leitor de tela: só muda quando o texto chega ou deixa de chegar, nunca a cada letra. */
  protected readonly spoken = linkedSignal<BarState, string>({
    source: this.state,
    computation: (state, before) => {
      if (state === 'sent') return $localize`:@@tv.keyboard.in-sync:Texto na TV.`;
      if (state !== 'trouble') return before?.value ?? '';
      return this.sync.failure()?.code === TEXT_FIELD_CLOSED_CODE
        ? $localize`:@@tv.keyboard.open-field:Abra um campo de texto na TV.`
        : $localize`:@@tv.keyboard.failed:O texto não está chegando à TV.`;
    },
  });
  /** Quanto o iOS empurrou a parte visível para baixo da janela com o teclado aberto: a barra acompanha. */
  protected readonly viewTop = signal(0);

  constructor() {
    const destroyRef = inject(DestroyRef);
    destroyRef.onDestroy(() => this.sync.stop());
    // O texto que a TV ainda não tem segura a troca automática da casca; o que ela já tem, não.
    registerUnsavedWork(() => this.sync.hasPending(), 'live');

    effect((onCleanup) => {
      const next = this.target();
      if (next === 'calm' || next === 'trouble') return this.state.set(next);
      // Começou outro envio: a marca de que o texto chegou sai já.
      if (next === 'busy' && untracked(this.state) === 'sent') this.state.set('calm');
      const { textSlowMs, textSettledMs } = this.config;
      const wait = next === 'busy' ? textSlowMs : textSettledMs;
      const timer = setTimeout(() => this.state.set(next), wait);
      onCleanup(() => clearTimeout(timer));
    });

    // Voltou o caminho até a TV (o PC, a rede ou a própria TV): o que faltava vai sem esperar outra letra.
    effect(() => {
      this.store.link();
      this.store.status();
      if (this.store.canSend()) untracked(() => this.sync.resume());
    });

    const win = this.doc.defaultView as
      (Window & { CloseWatcher?: CloseWatcherType; visualViewport: VisualViewport | null }) | null;
    const viewport = win?.visualViewport;
    if (viewport) {
      const follow = () => this.viewTop.set(viewport.offsetTop);
      follow();
      viewport.addEventListener('resize', follow);
      viewport.addEventListener('scroll', follow);
      destroyRef.onDestroy(() => {
        viewport.removeEventListener('resize', follow);
        viewport.removeEventListener('scroll', follow);
      });
    }
    if (win?.CloseWatcher) {
      const watcher = new win.CloseWatcher();
      watcher.onclose = () => this.done.emit();
      destroyRef.onDestroy(() => watcher.destroy());
    }
  }

  /** Põe o foco no campo. Chamar dentro do toque: fora dele o iOS não abre o teclado do aparelho. */
  focus(): void {
    this.field().nativeElement.focus({ preventScroll: true });
  }

  /** O campo tem o foco: um toque nas teclas do controle não pode tirá-lo. */
  focused(): boolean {
    return this.doc.activeElement === this.field().nativeElement;
  }

  protected onComposition(composing: boolean): void {
    this.composing = composing;
    if (!composing) this.read();
  }

  /** Lê o campo e manda o que ele tem. Durante uma composição ele não é reescrito: o acerto espera o fim dela. */
  protected read(event?: Event): void {
    const field = this.field().nativeElement;
    const { text, caret } = fitText(
      field.value,
      field.selectionStart ?? field.value.length,
      TV_TEXT_MAX,
    );
    const composing = this.composing || (event as InputEvent | undefined)?.isComposing === true;
    if (text !== field.value && !composing) {
      field.value = text;
      field.setSelectionRange(caret, caret);
    }
    this.text.set(text);
    this.sync.change(text);
  }

  /** Enter manda o que falta e fecha o teclado do aparelho (a TV não tem tecla de Enter, e o OK dela aperta outra letra). */
  protected submit(event: Event): void {
    event.preventDefault();
    this.sync.flush();
    this.field().nativeElement.blur();
  }

  /** Esvazia o campo do celular e o da TV: vazio é um texto como outro qualquer, e vai sem esperar a cauda. */
  protected clear(): void {
    this.field().nativeElement.value = '';
    this.read();
    this.sync.flush();
    this.focus();
  }

  /** O Esc de um diálogo aberto por cima, ou o que cancela uma composição, não é da barra. */
  protected onEscape(event: Event): void {
    const inDialog = (event.target as Partial<Element>).closest?.('dialog');
    if (event.defaultPrevented || (event as KeyboardEvent).isComposing || inDialog) return;
    event.preventDefault();
    this.done.emit();
  }
}
