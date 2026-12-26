import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  afterNextRender,
  inject,
  output,
  viewChild,
} from '@angular/core';
import {
  closeDialog,
  leaveDialog,
  onDialogBackdropClick,
  restoreDialogFocus,
} from '../../../shared/ui/dialog-motion';
import { PcShortcutPanel } from './shortcut-panel';

/**
 * A folha de atalhos (⚡): sobe de baixo com o painel de atalhos. Tocar num atalho o envia e a folha **fica aberta** (o segundo
 * toque encadeia: Alt+Tab, Alt+Tab); fecha pelo X, pelo Esc ou tocando fora.
 */
@Component({
  selector: 'app-pc-shortcut-sheet',
  imports: [PcShortcutPanel],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <dialog
      #dialog
      class="sheet ui-dialog flat"
      aria-labelledby="pc-shortcuts-title"
      (cancel)="dismiss($event)"
    >
      <app-pc-shortcut-panel [closable]="true" (dismissed)="dismiss()" (media)="toMedia()" />
    </dialog>
  `,
  styles: `
    /* O respiro de cima é do cabeçalho do painel, que gruda no topo quando a grade rola. */
    .sheet {
      padding-top: 0;
    }
  `,
})
export class PcShortcutSheet {
  readonly closed = output<void>();
  /** Depois de fechar, pela linha de Mídia. */
  readonly media = output<void>();

  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');
  private opener: Element | null = null;
  private gone = false;

  constructor() {
    inject(DestroyRef).onDestroy(() => (this.gone = true));
    afterNextRender(() => {
      const dialog = this.dialog().nativeElement;
      this.opener = document.activeElement;
      dialog.showModal();
      onDialogBackdropClick(dialog, () => this.dismiss());
      // O foco começa no título, não no lápis: o primeiro botão focado pareceria ligado.
      dialog.querySelector<HTMLElement>('h2')?.focus();
    });
  }

  /** Fecha a folha (o navegador também chega aqui pelo Esc: quem tira a folha do DOM é a página). */
  protected dismiss(event?: Event, then?: () => void): void {
    event?.preventDefault();
    const dialog = this.dialog().nativeElement;
    leaveDialog(dialog, () => {
      if (this.gone) return;
      closeDialog(dialog);
      restoreDialogFocus(this.opener);
      this.closed.emit();
      then?.();
    });
  }

  protected toMedia(): void {
    this.dismiss(undefined, () => this.media.emit());
  }
}
