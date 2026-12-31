import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

/** One drawing per action, used everywhere the action appears (header, bottom keys, menu, power sheet). */
export type PcIconName =
  | 'back'
  | 'more'
  | 'power'
  | 'keyboard'
  | 'arrows'
  | 'shortcuts'
  | 'media'
  | 'clipboard'
  | 'gestures'
  | 'tour'
  | 'apps'
  | 'fullscreen'
  | 'reconnect'
  | 'options'
  | 'up'
  | 'down'
  | 'left'
  | 'right'
  | 'enter'
  | 'folder'
  | 'folder-new'
  | 'file'
  | 'copy'
  | 'move'
  | 'rename'
  | 'receive'
  | 'send'
  | 'trash'
  | 'check';

const dot = (cx: number, cy: number) =>
  `M${cx - 1.25} ${cy}a1.25 1.25 0 1 0 2.5 0a1.25 1.25 0 1 0 -2.5 0`;

/** Same 24 px grid and 2 px stroke as the TV icons; `back`, `power`, `keyboard`, `media`, `tour`, `up` and `down` are the TV drawings. */
export const PC_ICON_PATHS: Readonly<Record<PcIconName, string>> = {
  back: 'M19 12H5 M11 6l-6 6 6 6',
  more: `${dot(12, 5.5)} ${dot(12, 12)} ${dot(12, 18.5)}`,
  power: 'M12 3.5V11 M7.2 6.6a7.5 7.5 0 1 0 9.6 0',
  keyboard:
    'M5.5 6h13a3 3 0 0 1 3 3v6a3 3 0 0 1-3 3h-13a3 3 0 0 1-3-3V9a3 3 0 0 1 3-3z M6.5 10h.01 M10 10h.01 M14 10h.01 M17.5 10h.01 M8 14h8',
  arrows:
    'M12 3v18 M3 12h18 M9.5 5.5 12 3l2.5 2.5 M9.5 18.5 12 21l2.5-2.5 M5.5 9.5 3 12l2.5 2.5 M18.5 9.5 21 12l-2.5 2.5',
  shortcuts: 'M13 2.5 4.5 13.5h6.5l-1 8 8.5-11h-6.5z',
  media: 'M8 5.6v12.8L18.4 12z',
  clipboard:
    'M9.5 3h5a1.5 1.5 0 0 1 1.5 1.5v1.5a1.5 1.5 0 0 1-1.5 1.5h-5A1.5 1.5 0 0 1 8 6V4.5A1.5 1.5 0 0 1 9.5 3z M6.5 5v1.5a3 3 0 0 0 3 3h5a3 3 0 0 0 3-3V5a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-11a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z',
  gestures:
    'M9 15V5.5a1.5 1.5 0 0 1 3 0V11 M12 10V9a1.5 1.5 0 0 1 3 0v2 M15 10.5a1.5 1.5 0 0 1 3 0V15a6 6 0 0 1-6 6h-1a6 6 0 0 1-5-2.7l-2.4-3.8a1.5 1.5 0 0 1 2.5-1.6L9 15',
  tour: 'M7 4l12 8-12 8z',
  apps: 'M4 4h6v6H4z M14 4h6v6h-6z M4 14h6v6H4z M14 14h6v6h-6z',
  fullscreen: 'M4 9V4h5 M15 4h5v5 M20 15v5h-5 M9 20H4v-5',
  reconnect: 'M19.5 12a7.5 7.5 0 1 1-2.2-5.3 M19.5 4v4h-4',
  options: 'M4 7h9 M17 7h3 M4 17h3 M11 17h9 M15 5v4 M9 15v4',
  up: 'M6 14.5l6-6 6 6',
  down: 'M6 9.5l6 6 6-6',
  left: 'M14.5 6l-6 6 6 6',
  right: 'M9.5 6l6 6-6 6',
  enter: 'M20 6v6a2 2 0 0 1-2 2H5 M9 10l-4 4 4 4',
  folder: 'M3.5 7a2 2 0 0 1 2-2h3.8l2.2 2.5h7a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z',
  'folder-new':
    'M3.5 7a2 2 0 0 1 2-2h3.8l2.2 2.5h7a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z M12 10.5v5 M9.5 13h5',
  file: 'M13.5 3.5h-6a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h9a2 2 0 0 0 2-2v-10z M13.5 3.5v5h5',
  copy: 'M10 8.5h8a1.5 1.5 0 0 1 1.5 1.5v8a1.5 1.5 0 0 1-1.5 1.5h-8A1.5 1.5 0 0 1 8.5 18v-8A1.5 1.5 0 0 1 10 8.5z M5.5 15.5A1.5 1.5 0 0 1 4 14V6a1.5 1.5 0 0 1 1.5-1.5h8A1.5 1.5 0 0 1 15 6',
  move: 'M4 12h15 M13 6l6 6-6 6',
  rename: 'M4 20h4L19 9l-4-4L4 16z M13.5 6.5l4 4',
  receive: 'M12 4v11 M7 10.5l5 5 5-5 M5 20h14',
  send: 'M12 15.5V4.5 M7 9l5-5 5 5 M5 20h14',
  trash: 'M4.5 7h15 M9.5 7V4.5h5V7 M6.5 7l1 13h9l1-13 M10.5 11v5 M13.5 11v5',
  check: 'M5.5 12.5l4.5 4.5 9-10',
};

const FILLED: ReadonlySet<PcIconName> = new Set<PcIconName>([
  'more',
  'shortcuts',
  'media',
  'clipboard',
]);
/** The filled drawings that are complete without the 2 px stroke around them. */
const STROKELESS: ReadonlySet<PcIconName> = new Set<PcIconName>(['more', 'clipboard']);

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
      [attr.stroke]="strokeless() ? 'none' : 'currentColor'"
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
  protected readonly strokeless = computed(() => STROKELESS.has(this.name()));
}
