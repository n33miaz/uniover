import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import type { ClimateMode } from './climate-types';

// Drawings on a 24 grid: snowflake, sun, drop, wind, and two arrows in a circle.
const PATHS: Record<ClimateMode | 'unit', string> = {
  cool: 'M12 3v18 M4.2 7.5l15.6 9 M19.8 7.5l-15.6 9 M9.5 4.5L12 7l2.5-2.5 M9.5 19.5L12 17l2.5 2.5',
  heat: 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8z M12 2.5v2.5 M12 19v2.5 M2.5 12H5 M19 12h2.5 M5.3 5.3L7 7 M17 17l1.7 1.7 M18.7 5.3L17 7 M7 17l-1.7 1.7',
  dry: 'M12 3.5c3.6 4.2 5.8 7 5.8 10.2a5.8 5.8 0 0 1-11.6 0C6.2 10.5 8.4 7.7 12 3.5z',
  fan: 'M3 9h11a2.7 2.7 0 1 0-2.6-3.5 M3 13h15.3a2.6 2.6 0 1 1-2.5 3.4 M3 17h7.5a2 2 0 1 1-1.9 2.6',
  auto: 'M19.5 10a7.8 7.8 0 0 0-14.2-2 M5 4v4.2h4.2 M4.5 14a7.8 7.8 0 0 0 14.2 2 M19 20v-4.2h-4.2',
  unit: 'M5 5h14a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z M7 10h10 M8 16v3 M12 16v3 M16 16v3',
};

/** The drawing of a mode; without a mode, the unit itself. */
@Component({
  selector: 'app-climate-icon',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { 'aria-hidden': 'true' },
  template: `<svg viewBox="0 0 24 24"><path [attr.d]="paths[mode() ?? 'unit']" /></svg>`,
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
export class ClimateIcon {
  readonly mode = input.required<ClimateMode | null>();
  protected readonly paths = PATHS;
}
