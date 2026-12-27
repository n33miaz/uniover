import { ChangeDetectionStrategy, Component } from '@angular/core';

/** The robot from above, on a 24 grid: the body, the bumper, the turret and the button. */
@Component({
  selector: 'app-vacuum-icon',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { 'aria-hidden': 'true' },
  template: `<svg viewBox="0 0 24 24"><path [attr.d]="drawing" /></svg>`,
  styles: `
    :host {
      display: inline-flex;
      flex: none;
      width: var(--glyph-size, 24px);
      height: var(--glyph-size, 24px);
    }
    svg {
      width: 100%;
      height: 100%;
      fill: none;
      stroke: currentColor;
      stroke-width: 1.75;
      stroke-linecap: round;
      stroke-linejoin: round;
    }
  `,
})
export class VacuumIcon {
  protected readonly drawing =
    'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z M6.2 9.2a6.5 6.5 0 0 1 11.6 0 M12 10.2a2.6 2.6 0 1 0 0 5.2 2.6 2.6 0 0 0 0-5.2z M12 18.2h.01';
}
