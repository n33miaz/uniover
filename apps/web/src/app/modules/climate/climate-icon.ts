import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import type { ClimateMode, ClimateQuickId } from './climate-types';

type Drawing = ClimateMode | ClimateQuickId | 'offline';

// Drawings on a 24 grid: snowflake, sun, drop, wind, and two arrows in a circle; then the ones of the quick keys: a vane
// with the air going up and down, and from side to side, a leaf, a moon, a clock and a lamp; and no Wi-Fi.
const PATHS: Record<Drawing | 'unit', string> = {
  cool: 'M12 3v18 M4.2 7.5l15.6 9 M19.8 7.5l-15.6 9 M9.5 4.5L12 7l2.5-2.5 M9.5 19.5L12 17l2.5 2.5',
  heat: 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8z M12 2.5v2.5 M12 19v2.5 M2.5 12H5 M19 12h2.5 M5.3 5.3L7 7 M17 17l1.7 1.7 M18.7 5.3L17 7 M7 17l-1.7 1.7',
  dry: 'M12 3.5c3.6 4.2 5.8 7 5.8 10.2a5.8 5.8 0 0 1-11.6 0C6.2 10.5 8.4 7.7 12 3.5z',
  fan: 'M3 9h11a2.7 2.7 0 1 0-2.6-3.5 M3 13h15.3a2.6 2.6 0 1 1-2.5 3.4 M3 17h7.5a2 2 0 1 1-1.9 2.6',
  auto: 'M19.5 10a7.8 7.8 0 0 0-14.2-2 M5 4v4.2h4.2 M4.5 14a7.8 7.8 0 0 0 14.2 2 M19 20v-4.2h-4.2',
  swingVertical: 'M3.5 5h8 M3.5 12h8 M3.5 19h8 M17.5 4v16 M14.5 7l3-3 3 3 M14.5 17l3 3 3-3',
  swingHorizontal: 'M5 3.5v8 M12 3.5v8 M19 3.5v8 M4 17.5h16 M7 14.5l-3 3 3 3 M17 14.5l3 3-3 3',
  energySaving: 'M5 19c0-9 5-14 15-14 0 10-5 14.5-11 14.5-2 0-3.2-.8-4-2 M5 21c1-5 4-8.5 9-10.5',
  sleep: 'M19.5 14.2A7.8 7.8 0 0 1 9.8 4.500a7.8 7.8 0 1 0 9.7 9.700z',
  offTimer: 'M12 7.500V12l3 2 M20.5 12a8.5 8.5 0 1 1-17 0 8.5 8.5 0 0 1 17 0z',
  displayLight:
    'M9 17.500h6 M10 20.500h4 M9 17.500c0-2.5-3-3.7-3-7.500a6 6 0 0 1 12 0c0 3.8-3 5-3 7.5',
  offline:
    'M3 3l18 18 M5.5 12.5a10 10 0 0 1 4-2.3 M14.5 10.2a10 10 0 0 1 4 2.3 M9 16a5 5 0 0 1 6 0 M12 19.5h.01',
  unit: 'M5 5h14a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z M7 10h10 M8 16v3 M12 16v3 M16 16v3',
};

/** The drawing of a mode or of a quick key; without one, the unit itself. */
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
  readonly mode = input.required<Drawing | null>();
  protected readonly paths = PATHS;
}
