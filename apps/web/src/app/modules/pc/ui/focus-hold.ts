/**
 * Um toque nas teclas da tela está em curso (do `pointerdown` ao fim do toque ou ao clique): a perda de foco que vem junto
 * não é o sistema. Segurar Apagar ou uma seta por muito tempo não pode fechar o teclado.
 */
export class FocusHold {
  private holding = false;
  private stopHolding: (() => void) | null = null;

  constructor(private readonly doc: Document) {}

  get active(): boolean {
    return this.holding;
  }

  start(): void {
    if (this.holding) return;
    this.holding = true;
    const win = this.doc.defaultView;
    const end = () => {
      win?.removeEventListener('pointerup', end, true);
      win?.removeEventListener('pointercancel', end, true);
      // O clique vem logo depois de soltar: ele devolve o foco antes de a proteção acabar.
      setTimeout(() => this.release(), 0);
    };
    this.stopHolding = end;
    win?.addEventListener('pointerup', end, true);
    win?.addEventListener('pointercancel', end, true);
  }

  release(): void {
    this.holding = false;
    const win = this.doc.defaultView;
    if (this.stopHolding) {
      win?.removeEventListener('pointerup', this.stopHolding, true);
      win?.removeEventListener('pointercancel', this.stopHolding, true);
    }
    this.stopHolding = null;
  }
}
