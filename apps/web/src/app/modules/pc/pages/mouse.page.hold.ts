import { computed, signal } from '@angular/core';
import type { PcStore } from '../data/pc-store';
import { tick } from '../input/haptics';

/** The left button of the PC, as the finger that presses and releases it sees it. */
export type HoldButton = Pick<
  PcStore,
  'dragging' | 'buttonBusy' | 'pressEpoch' | 'startDrag' | 'release'
>;

/** The left button pressed by a finger held still on the touchpad surface. */
export class MousePageHold {
  /** Uma pressão longa apertou o botão (vale na hora, antes de a resposta do PC chegar: o iOS não vibra). */
  private readonly pressing = signal(false);
  /** O botão está apertado (ou acabou de ser apertado pelo dedo): a superfície mostra isso com força. */
  readonly holding = computed(() => this.pressing() || this.store.dragging());
  /** O botão está apertado por uma pressão longa (e então é o fim do dedo que solta; o "Arrastar" é do botão). */
  private pressHold = false;
  /** O número do aperto que este dedo começou: o fim do dedo só solta esse (não um mais novo, do botão "Arrastar"). */
  private holdEpoch = 0;

  constructor(private readonly store: HoldButton) {}

  /**
   * Um dedo parado apertou o botão esquerdo. Se o "Arrastar" já o segurava, ou o aperto dele ainda está saindo, o dedo não
   * assume nada: o fim do dedo não pode soltar o que não apertou.
   */
  startHold(): void {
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

  endHold(): void {
    if (!this.pressHold) return;
    this.pressHold = false;
    this.pressing.set(false);
    // Um aperto mais novo (o botão "Arrastar" tocado enquanto o dedo ainda estava na tela) não é deste dedo.
    if (this.store.pressEpoch !== this.holdEpoch) return;
    void this.store.release({ persistent: true });
  }
}
