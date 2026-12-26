import { Component, ElementRef, afterNextRender, input, output, viewChild } from '@angular/core';
import {
  closeDialog,
  leaveDialog,
  onDialogBackdropClick,
  restoreDialogFocus,
} from './dialog-motion';

/**
 * A moldura das folhas "Personalizar" (a da Início e a do controle da TV): sobe de baixo, com a alça e o título no alto, os
 * grupos de ajustes de quem a usa no meio e, sempre à mão na base, voltar ao padrão e "Concluir". Cada mudança vale na hora:
 * por isso não há "Aplicar", e Esc e o toque fora só fecham. Os grupos usam `customize-block.css`, que cada folha inclui.
 */
@Component({
  selector: 'app-customize-frame',
  template: `
    <dialog
      #dialog
      class="sheet ui-dialog brief"
      [attr.aria-labelledby]="titleId()"
      (cancel)="close($event)"
    >
      <span class="grabber" aria-hidden="true"></span>
      <h2 [id]="titleId()" class="sheet-title" i18n="@@customize.title">Personalizar</h2>
      <div class="content"><ng-content /></div>
      <div class="footer sheet-bar sheet-buttons">
        <button
          type="button"
          class="restore secondary ui-btn"
          [disabled]="!customized()"
          (click)="restore()"
        >
          {{ restoreLabel() }}
        </button>
        <button
          #done
          type="button"
          class="done primary ui-btn"
          autofocus
          (click)="close()"
          i18n="@@customize.done"
        >
          Concluir
        </button>
      </div>
    </dialog>
  `,
  styles: `
    .sheet[open],
    .content {
      display: flex;
      flex-direction: column;
      gap: var(--space-4);
    }
    /* Os grupos não encolhem: quem rola é a folha. */
    .content {
      flex: none;
    }
    .grabber {
      margin-bottom: calc(-1 * var(--space-1));
    }
    /* Metade para cada um; o texto que não cabe na metade dele toma do outro, e nenhum quebra em duas linhas. */
    .restore,
    .done {
      min-width: max-content;
      padding-inline: var(--space-2);
      white-space: nowrap;
    }
  `,
})
export class CustomizeFrame {
  readonly titleId = input.required<string>();
  readonly restoreLabel = input.required<string>();
  /** Há algo diferente do padrão: só então há o que restaurar. */
  readonly customized = input.required<boolean>();
  readonly restored = output<void>();
  readonly closed = output<void>();

  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');
  private readonly doneButton = viewChild.required<ElementRef<HTMLButtonElement>>('done');
  private opener: Element | null = null;

  constructor() {
    afterNextRender(() => {
      // showModal prende o foco na folha (em "Concluir", para o teclado do aparelho não abrir sozinho), deixa o resto
      // inerte e trata o Esc.
      const dialog = this.dialog().nativeElement;
      this.opener = document.activeElement;
      dialog.showModal();
      // O fundo escurecido é o próprio <dialog>; só fecha se o toque começou e terminou fora da folha.
      onDialogBackdropClick(dialog, () => this.close());
    });
  }

  /** Para quem acabou de tirar da folha o controle que tinha o foco: ele não pode se perder. */
  focusDone(): void {
    this.doneButton().nativeElement.focus();
  }

  protected restore(): void {
    this.restored.emit();
    // O botão vai ficar desligado (já está no padrão).
    this.focusDone();
  }

  protected close(event?: Event): void {
    event?.preventDefault(); // quem tira a folha do DOM é a página; evita o fechamento duplo do navegador
    const dialog = this.dialog().nativeElement;
    leaveDialog(dialog, () => {
      closeDialog(dialog);
      restoreDialogFocus(this.opener);
      this.closed.emit();
    });
  }
}
