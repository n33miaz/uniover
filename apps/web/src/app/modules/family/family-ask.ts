import { Component, ElementRef, afterNextRender, inject, input, output } from '@angular/core';

/** The question before something that takes the access away, in the place of the button that asked for it. */
@Component({
  selector: 'app-family-ask',
  template: `
    <p>{{ question() }}</p>
    <div class="sheet-buttons">
      <button type="button" class="ui-btn" (click)="answered.emit(false)" i18n="@@family.cancel">
        Voltar
      </button>
      <button type="button" class="ui-btn danger" [disabled]="busy()" (click)="answered.emit(true)">
        {{ action() }}
      </button>
    </div>
  `,
  styles: `
    :host {
      display: block;
    }
    p {
      margin: 0 0 var(--space-3);
      font-weight: 650;
      text-wrap: pretty;
    }
  `,
})
export class FamilyAsk {
  readonly question = input.required<string>();
  readonly action = input.required<string>();
  readonly busy = input(false);
  readonly answered = output<boolean>();

  constructor() {
    const host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
    // The question starts on the safe side.
    afterNextRender(() => {
      host.querySelector('button')?.focus();
      // It opens softly in height: once open, it comes whole into sight.
      const opening = host.closest('.ui-collapse')?.getAnimations?.() ?? [];
      void Promise.allSettled(opening.map(({ finished }) => finished)).then(() => {
        if (host.isConnected) host.scrollIntoView?.({ block: 'nearest' });
      });
    });
  }
}
