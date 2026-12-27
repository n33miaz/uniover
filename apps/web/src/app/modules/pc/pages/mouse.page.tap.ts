import type { PcArmed } from '../data/pc-armed';
import type { PcStore } from '../data/pc-store';
import type { PcClickModifier } from '../data/pc-types';
import { tick } from '../input/haptics';
import type { PadButton } from '../input/pad-gesture';

/** The click of the PC, as a tap or one of the click buttons sends it. */
export type ClickStore = Pick<PcStore, 'supportsClickV2' | 'canSend' | 'click'>;

/** The clicks made by taps, and the armed modifiers each one carries. */
export class MousePageTap {
  /** O botão e o que o último toque levou armado: os toques seguintes da sequência levam o mesmo (ver `press`). */
  private tapSequence: {
    readonly button: PadButton;
    readonly modifiers: readonly PcClickModifier[];
  } | null = null;

  constructor(
    private readonly store: ClickStore,
    private readonly armed: Pick<PcArmed, 'takeForClick'>,
  ) {}

  /**
   * Um toque. Num PC com `pc.click.v2` o Ctrl, o Shift e o Alt armados valem para ele (Ctrl+clique) e se soltam, e o segundo
   * toque de um toque duplo leva o intervalo desde o primeiro (`gapMs`). Num agente anterior o toque sai como sempre e o que
   * está armado segue armado, em vez de se perder sem efeito.
   */
  press(button: PadButton, gapMs?: number): void {
    tick();
    if (!this.store.supportsClickV2() || !this.store.canSend()) {
      this.tapSequence = null;
      void this.store.click(button);
      return;
    }
    const taken = this.armed.takeForClick();
    // O Ctrl armado vale para a sequência inteira (o toque duplo, o triplo): um toque que continua a anterior (leva o
    // intervalo, `gapMs`) e do mesmo botão repete o que o anterior levou, se nada novo foi armado entre eles. Um toque que
    // começa de novo (sem intervalo) começa só com o que está armado.
    const carried =
      gapMs !== undefined && this.tapSequence?.button === button ? this.tapSequence.modifiers : [];
    const modifiers = taken.length > 0 ? taken : carried;
    this.tapSequence = { button, modifiers };
    void this.store.click(button, undefined, { modifiers, gapMs });
  }
}
