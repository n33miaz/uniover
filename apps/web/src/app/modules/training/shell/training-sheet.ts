import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  afterNextRender,
  input,
  output,
  viewChild,
} from '@angular/core';
import {
  closeDialog,
  leaveDialog,
  onDialogBackdropClick,
  restoreDialogFocus,
} from '../../../shared/ui/dialog-motion';

/** Quanto o dedo precisa levar o puxador para a folha fechar (o mesmo do painel da TV). */
const DRAG_CLOSE_PX = 72;

let nextSheetId = 0;

/**
 * Folha que sobe de baixo, sem botão de fechar no canto: a saída é o "Fechar" do rodapé (ou o Esc, um toque fora, ou
 * arrastar o puxador para baixo). É um `<dialog>` modal: o foco fica preso nela e o resto da tela fica inerte. A folha desce antes de avisar o
 * pai por `closed`, que é quem a tira do DOM. O miolo vai por projeção; o rodapé leva o "Fechar" e, se quiser, ações
 * a mais (`<button sheetAction>`).
 */
@Component({
  selector: 'app-training-sheet',
  templateUrl: './training-sheet.html',
  styleUrl: './training-sheet.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TrainingSheet {
  readonly heading = input.required<string>();
  /** Texto do botão de saída; "Fechar" vale para folhas só de leitura, "Cancelar" para as que decidem algo. */
  readonly dismissLabel = input<string>($localize`:@@training.sheet.close:Fechar`);
  readonly closed = output<void>();

  protected readonly titleId = `training-sheet-title-${nextSheetId++}`;
  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');
  private opener: Element | null = null;
  private leaving = false;
  private dragging = false;
  private dragFrom = 0;
  private dragged = 0;

  constructor() {
    afterNextRender(() => {
      const dialog = this.dialog().nativeElement;
      // showModal prende o foco na folha, deixa o resto da tela inerte e trata o Esc.
      this.opener = document.activeElement;
      dialog.showModal();
      // O fundo escurecido é o próprio <dialog>; só fecha se o toque começou e terminou fora da folha.
      onDialogBackdropClick(dialog, () => this.close());
    });
  }

  /** Toca a descida e só então avisa o pai; um segundo pedido durante a descida não repete o aviso. */
  close(event?: Event): void {
    event?.preventDefault(); // o pai tira a folha do DOM; evita o fechamento duplo do navegador
    if (this.leaving) return;
    this.leaving = true;
    const dialog = this.dialog().nativeElement;
    if (this.dragged > 0) {
      // A descida continua de onde o dedo largou, e nunca volta para cima.
      dialog.style.setProperty('--dialog-shift', `max(${this.dragged}px, 40px)`);
      dialog.style.removeProperty('translate');
    }
    leaveDialog(dialog, () => {
      closeDialog(dialog);
      restoreDialogFocus(this.opener);
      this.closed.emit();
    });
  }

  protected grab(event: PointerEvent): void {
    if (this.leaving || !event.isPrimary || event.button !== 0) return;
    this.dragFrom = event.clientY;
    this.dragging = true;
    // A classe vai direto no diálogo: a saída, no mesmo toque, já precisa encontrá-lo sem ela.
    this.dialog().nativeElement.classList.add('dragging');
    (event.currentTarget as Element).setPointerCapture?.(event.pointerId);
  }

  protected drag(event: PointerEvent): void {
    if (!this.dragging) return;
    // Só acompanha o dedo no sentido de fechar: para baixo.
    this.dragged = Math.max(0, event.clientY - this.dragFrom);
    this.dialog().nativeElement.style.setProperty('translate', `0 ${this.dragged}px`);
  }

  protected drop(released: boolean): void {
    if (!this.dragging) return;
    this.dragging = false;
    const dialog = this.dialog().nativeElement;
    dialog.classList.remove('dragging');
    if (released && this.dragged >= DRAG_CLOSE_PX) {
      this.close();
      return;
    }
    this.dragged = 0;
    dialog.style.removeProperty('translate');
  }
}
