import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  ViewEncapsulation,
  afterNextRender,
  inject,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import {
  closeDialog,
  leaveDialog,
  onDialogBackdropClick,
  restoreDialogFocus,
} from './dialog-motion';
import { PressFx, type PressFxKind } from './press-fx';
import { TvIcon } from './tv-icon';

/**
 * A janela de energia, a mesma na TV e no PC: abre no centro, sem título visível nem botão de fechar (a saída é tocar fora
 * ou Esc). Dentro dela vão as linhas: `PowerRow`, `PowerFold` e o agendamento (`PowerSchedule`). O foco começa na própria
 * janela, nunca na ação destrutiva. O que falhou aparece no alto, com a janela aberta. O `closed` só sai depois da saída
 * suave, para a página não desmontar a janela no meio dela.
 */
@Component({
  selector: 'app-power-window',
  changeDetection: ChangeDetectionStrategy.OnPush,
  // Uma cópia só do estilo: ele vale para as linhas postas aqui dentro (ver o começo do CSS).
  encapsulation: ViewEncapsulation.None,
  template: `
    <dialog
      #dialog
      class="modal"
      tabindex="-1"
      [attr.aria-label]="label()"
      (cancel)="dismiss($event)"
    >
      @if (error(); as text) {
        <p class="ui-notice bad" role="alert">{{ text }}</p>
      }
      <ng-content />
    </dialog>
  `,
  styleUrl: './power-window.css',
})
export class PowerWindow {
  /** O nome da janela para o leitor de tela: sem título visível, ele diz o que ela faz. */
  readonly label = input.required<string>();
  readonly error = input<string | null>(null);
  /** Um pedido está a caminho: a janela não fecha. */
  readonly busy = input(false);
  readonly closed = output<void>();

  /** A saída já começou: nem um segundo toque nem um segundo pedido valem mais. */
  leaving = false;
  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');
  private opener: Element | null = null;
  private gone = false;

  constructor() {
    inject(DestroyRef).onDestroy(() => (this.gone = true));
    afterNextRender(() => {
      // showModal prende o foco na janela, deixa o resto inerte e trata o Esc.
      const dialog = this.dialog().nativeElement;
      this.opener = document.activeElement;
      dialog.showModal();
      // A primeira opção é destrutiva: o foco entra na própria janela, e o Tab leva às opções.
      dialog.focus({ preventScroll: true });
      // O fundo escurecido é o próprio <dialog>; só fecha se o toque começou e terminou fora da janela.
      onDialogBackdropClick(dialog, () => this.dismiss());
    });
  }

  protected dismiss(event?: Event): void {
    event?.preventDefault(); // quem tira a janela do DOM é a página; evita o fechamento duplo do navegador
    if (!this.busy()) this.leave();
  }

  /** Quem a usa chama quando o pedido deu certo. */
  leave(): void {
    if (this.leaving) return;
    this.leaving = true;
    const dialog = this.dialog().nativeElement;
    leaveDialog(dialog, () => {
      if (this.gone) return;
      closeDialog(dialog);
      restoreDialogFocus(this.opener);
      this.closed.emit();
    });
  }
}

/** Uma opção da janela de energia: o ícone (o que for posto dentro dela) e o nome, com uma linha de explicação se precisar. */
@Component({
  selector: 'app-power-row',
  imports: [PressFx],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'opt', '[class.danger]': 'danger()' },
  template: `
    <button
      type="button"
      class="opt-head"
      [class]="name()"
      [appPressFx]="fx()"
      [disabled]="disabled()"
      [attr.aria-busy]="working() ? 'true' : null"
      (click)="chosen.emit()"
    >
      <span class="opt-icon" aria-hidden="true"><ng-content /></span>
      <span class="opt-text">
        <span class="opt-title">{{ heading() }}</span>
        @if (hint(); as text) {
          <span class="opt-hint">{{ text }}</span>
        }
      </span>
    </button>
  `,
})
export class PowerRow {
  readonly heading = input.required<string>();
  /** A classe do botão, para quem precisa achá-lo. */
  readonly name = input('');
  readonly hint = input<string | null>(null);
  readonly fx = input<PressFxKind>('pop');
  /** O cartão em destaque, vermelho. */
  readonly danger = input(false);
  readonly disabled = input(false);
  /** O pedido desta opção demora: o botão se anuncia ocupado. */
  readonly working = input(false);
  readonly chosen = output<void>();
}

/** Uma opção que abre no lugar: a linha leva o ícone, e o corpo (o que tiver o atributo `body`) começa fechado. */
@Component({
  selector: 'app-power-fold',
  imports: [PressFx, TvIcon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'opt', '[class.expanded]': 'open()' },
  template: `
    <button
      type="button"
      class="opt-head"
      [class]="name() + '-toggle'"
      [appPressFx]="fx()"
      [attr.aria-controls]="'power-' + name() + '-body'"
      [attr.aria-expanded]="open()"
      (click)="open.set(!open())"
    >
      <span class="opt-icon" aria-hidden="true"><ng-content /></span>
      <span [id]="'power-' + name() + '-title'" class="opt-title">{{ heading() }}</span>
      <app-tv-icon class="chevron" name="down" />
    </button>
    <div [id]="'power-' + name() + '-body'" class="opt-body" [attr.inert]="open() ? null : ''">
      <div>
        <div class="opt-inner"><ng-content select="[body]" /></div>
      </div>
    </div>
  `,
})
export class PowerFold {
  readonly heading = input.required<string>();
  /** O que distingue os ids desta linha dos das outras. */
  readonly name = input.required<string>();
  readonly fx = input<PressFxKind>('pop');
  /** O corpo está aberto: quem põe o ícone aqui dentro pode acompanhar. */
  readonly open = signal(false);
}
