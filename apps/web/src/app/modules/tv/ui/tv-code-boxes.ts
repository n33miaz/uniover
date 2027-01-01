import { Component, input, output } from '@angular/core';

/** The code of the TV: six boxes to look at and one real field over them. What is typed is of who uses it. */
@Component({
  selector: 'app-tv-code-boxes',
  template: `
    @for (at of cells; track at) {
      <b
        aria-hidden="true"
        [class.in]="at < code().length"
        [class.now]="open() && at === code().length"
        >{{ code()[at] }}</b
      >
    }
    @if (open()) {
      <input
        class="code"
        data-focus
        name="uniover-tv-code"
        autocomplete="off"
        [attr.autocapitalize]="'characters'"
        [attr.autocorrect]="'off'"
        spellcheck="false"
        [id]="fieldId()"
        [attr.aria-label]="label()"
        [value]="code()"
        (input)="typed.emit($event)"
      />
    }
  `,
  styleUrl: './tv-code-boxes.css',
  host: { '[class.wrong]': 'wrong()' },
})
export class TvCodeBoxes {
  readonly code = input.required<string>();
  /** The TV waits for the code: the field is there and the current box is marked. */
  readonly open = input(false);
  /** The code was no good: the boxes say so until another one is asked for. */
  readonly wrong = input(false);
  readonly fieldId = input.required<string>();
  readonly label = input.required<string>();
  readonly typed = output<Event>();

  protected readonly cells = [0, 1, 2, 3, 4, 5];
}
