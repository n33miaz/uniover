import { signal } from '@angular/core';

/**
 * Arrasto de uma linha de lista por um só ponteiro. A captura fica na lista, e não na alça: reordenar tira a linha do DOM
 * e a põe de volta, o que encerra a captura de quem está dentro dela e faria a soltura cair em outro elemento. A lista
 * escuta `pointermove`, `pointerup`, `pointercancel` e `lostpointercapture`; as linhas levam `data-id`.
 */
export class ListDrag {
  private readonly id = signal<string | null>(null);
  readonly dragging = this.id.asReadonly();
  private pointer: number | undefined;

  start(event: PointerEvent, id: string, list: HTMLElement): void {
    if (this.id() !== null) return;
    list.setPointerCapture?.(event.pointerId);
    this.pointer = event.pointerId;
    this.id.set(id);
  }

  /** A linha arrastada e a outra sobre a qual o ponteiro está; nulo quando não há o que trocar. */
  over(event: PointerEvent): { id: string; overId: string } | null {
    const id = this.id();
    if (!id || event.pointerId !== this.pointer) return null;
    const overId = (event.currentTarget as Element).ownerDocument
      .elementFromPoint?.(event.clientX, event.clientY)
      ?.closest<HTMLElement>('[data-id]')?.dataset['id'];
    return overId && overId !== id ? { id, overId } : null;
  }

  /** Soltura, cancelamento ou captura perdida: o arrasto acaba com a ordem que tiver. */
  end(event: PointerEvent): void {
    if (event.pointerId === this.pointer) this.id.set(null);
  }
}
