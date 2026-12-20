import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

/** One drawing per action, used everywhere the action appears (header, bottom keys, menu, power sheet). */
export type PcIconName =
  | 'back'
  | 'more'
  | 'power'
  | 'keyboard'
  | 'shortcuts'
  | 'media'
  | 'clipboard'
  | 'gestures'
  | 'apps'
  | 'fullscreen'
  | 'reconnect'
  | 'options'
  | 'up'
  | 'down'
  | 'left'
  | 'right';

const dot = (cx: number, cy: number) =>
  `M${cx - 1.25} ${cy}a1.25 1.25 0 1 0 2.5 0a1.25 1.25 0 1 0 -2.5 0`;

/** Same 24 px grid and 2 px stroke as the TV icons; `back`, `power`, `keyboard`, `up` and `down` are the TV drawings. */
export const PC_ICON_PATHS: Readonly<Record<PcIconName, string>> = {
  back: 'M19 12H5 M11 6l-6 6 6 6',
  more: `${dot(12, 5.5)} ${dot(12, 12)} ${dot(12, 18.5)}`,
  power: 'M12 3.5V11 M7.2 6.6a7.5 7.5 0 1 0 9.6 0',
  keyboard:
    'M5.5 6h13a3 3 0 0 1 3 3v6a3 3 0 0 1-3 3h-13a3 3 0 0 1-3-3V9a3 3 0 0 1 3-3z M6.5 10h.01 M10 10h.01 M14 10h.01 M17.5 10h.01 M8 14h8',
  shortcuts: 'M13 2.5 4.5 13.5h6.5l-1 8 8.5-11h-6.5z',
  media: 'M8 5.5v13l10.5-6.5z',
  clipboard: 'M9 4h6v3H9z M7 5.5H5.5v15h13v-15H17',
  gestures:
    'M9 15V5.5a1.5 1.5 0 0 1 3 0V11 M12 10V9a1.5 1.5 0 0 1 3 0v2 M15 10.5a1.5 1.5 0 0 1 3 0V15a6 6 0 0 1-6 6h-1a6 6 0 0 1-5-2.7l-2.4-3.8a1.5 1.5 0 0 1 2.5-1.6L9 15',
  apps: 'M4 4h6v6H4z M14 4h6v6h-6z M4 14h6v6H4z M14 14h6v6h-6z',
  fullscreen: 'M4 9V4h5 M15 4h5v5 M20 15v5h-5 M9 20H4v-5',
  reconnect: 'M19.5 12a7.5 7.5 0 1 1-2.2-5.3 M19.5 4v4h-4',
  options: 'M4 7h9 M17 7h3 M4 17h3 M11 17h9 M15 5v4 M9 15v4',
  up: 'M6 14.5l6-6 6 6',
  down: 'M6 9.5l6 6 6-6',
  left: 'M14.5 6l-6 6 6 6',
  right: 'M9.5 6l6 6-6 6',
};

const FILLED: ReadonlySet<PcIconName> = new Set<PcIconName>(['more']);

/** A decorative icon: the button around it carries the accessible name. */
@Component({
  selector: 'app-pc-icon',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <svg
      viewBox="0 0 24 24"
      aria-hidden="true"
      focusable="false"
      [attr.fill]="filled() ? 'currentColor' : 'none'"
      [attr.stroke]="filled() ? 'none' : 'currentColor'"
    >
      <path [attr.d]="path()" />
    </svg>
  `,
  styles: `
    :host {
      display: inline-grid;
      place-items: center;
    }
    svg {
      width: var(--pc-icon, 24px);
      height: var(--pc-icon, 24px);
      stroke-width: 2;
      stroke-linecap: round;
      stroke-linejoin: round;
    }
  `,
})
export class PcIcon {
  readonly name = input.required<PcIconName>();
  protected readonly path = computed(() => PC_ICON_PATHS[this.name()]);
  protected readonly filled = computed(() => FILLED.has(this.name()));
}
