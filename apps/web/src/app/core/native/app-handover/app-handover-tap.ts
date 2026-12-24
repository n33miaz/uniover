import { DOCUMENT, DestroyRef, Directive, ElementRef, inject, input } from '@angular/core';
import { AppHandover } from './app-handover.service';

const EVENTS = ['pointerdown', 'pointerup', 'pointercancel', 'click'] as const;

/**
 * The first tap on a control inside the element opens the app instead of reaching the control. It listens on the document,
 * before any listener of the controls: some act while the finger is still down. The app opens when the finger lifts, so a
 * gesture that scrolls the page is not a tap.
 */
@Directive({ selector: '[appHandoverTap]' })
export class AppHandoverTap {
  /** The CSS selector of what counts as a control. */
  readonly appHandoverTap = input.required<string>();

  private readonly handover = inject(AppHandover);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  /** The finger whose tap is for the app. */
  private pointer: number | null = null;
  /** The click that follows that tap is part of it. */
  private spent = false;

  constructor() {
    if (!this.handover.supported) return;
    const doc = inject(DOCUMENT);
    for (const type of EVENTS) doc.addEventListener(type, this.onEvent, { capture: true });
    inject(DestroyRef).onDestroy(() => {
      for (const type of EVENTS) doc.removeEventListener(type, this.onEvent, { capture: true });
    });
  }

  private readonly onEvent = (event: Event): void => {
    const onControl = this.isControl(event.target);
    const id = (event as PointerEvent).pointerId;
    switch (event.type) {
      case 'pointerdown':
        this.spent = false;
        this.pointer = onControl && this.handover.ready() ? id : null;
        if (this.pointer !== null) event.stopPropagation();
        return;
      case 'pointercancel':
        if (id === this.pointer) this.pointer = null;
        return;
      case 'pointerup':
        if (id !== this.pointer) return;
        this.pointer = null;
        if (!onControl) return;
        this.spent = true;
        break;
      default: {
        const echo = this.spent;
        this.spent = false;
        if (!onControl || !(echo || this.handover.ready())) return;
        event.preventDefault();
        event.stopPropagation();
        if (echo) return;
      }
    }
    event.stopPropagation();
    this.handover.open();
  };

  private isControl(target: EventTarget | null): boolean {
    if (!(target instanceof Element)) return false;
    const control = target.closest(this.appHandoverTap());
    return control !== null && this.host.contains(control);
  }
}
