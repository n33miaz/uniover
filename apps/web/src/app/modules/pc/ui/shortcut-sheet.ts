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
import { PcStore } from '../data/pc-store';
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
      <span class="grabber" aria-hidden="true"></span>
      <app-pc-shortcut-panel [closable]="true" (dismissed)="dismiss()" (media)="toMedia()" />
      @if (store.notice(); as notice) {
        <p class="notice ui-notice bad ui-rise" role="alert">{{ notice.message }}</p>
      }
    </dialog>
  `,
  styleUrl: './pc-sheet-frame.css',
  styles: `
    /* O respiro embaixo da alça é do cabeçalho do painel, que gruda no topo quando a grade rola. */
    .sheet[open] {
      gap: 0;
    }
    .grabber {
      margin-bottom: 0;
    }
    .notice {
      position: sticky;
      bottom: 0;
      z-index: 1;
      justify-content: center;
      margin: 10px 0 0;
      text-align: center;
    }
  `,
})
export class PcShortcutSheet {
  /** A falha de um atalho é contada aqui: a página, atrás da folha, não se lê. */
  protected readonly store = inject(PcStore);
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
