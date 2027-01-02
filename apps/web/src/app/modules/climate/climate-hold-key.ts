import { DestroyRef, Directive, ElementRef, inject, output } from '@angular/core';
import { HoldRepeater } from '../../shared/input/hold-repeater';

/** The same times as the volume keys of the TV. */
const DELAY_MS = 400;
const INTERVAL_MS = 250;

/** A key that acts on a click and repeats while it is held; the click that ends a hold does not count once more. */
@Directive({
  selector: 'button[appHoldKey]',
  host: {
    '(pointerdown)': 'start($event)',
    '(pointerup)': 'repeater.stop()',
    '(pointercancel)': 'repeater.stop()',
    '(pointerleave)': 'repeater.stop()',
    '(click)': 'click($event)',
    '(contextmenu)': '$event.preventDefault()',
  },
})
export class ClimateHoldKey {
  readonly appHoldKey = output<void>();

  private readonly key = inject<ElementRef<HTMLButtonElement>>(ElementRef).nativeElement;
  private repeated = false;
  protected readonly repeater = new HoldRepeater(
    () => {
      this.repeated = true;
      this.appHoldKey.emit();
    },
    DELAY_MS,
    INTERVAL_MS,
    () => this.key.disabled,
  );

  constructor() {
    inject(DestroyRef).onDestroy(() => this.stop());
  }

  /** Ends a hold from outside: the screen that has the key left, and `pointerup` may never come. */
  stop(): void {
    this.repeater.stop();
  }

  protected start(event: PointerEvent): void {
    if (event.button !== 0) return;
    this.repeated = false;
    this.repeater.start();
  }

  protected click(event: MouseEvent): void {
    // A key of the keyboard has no `detail`: it always counts.
    const ends = this.repeated && event.detail !== 0;
    this.repeated = false;
    if (!ends) this.appHoldKey.emit();
  }
}
