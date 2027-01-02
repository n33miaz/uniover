import { Component, computed, input } from '@angular/core';

/** `fill` is the soft stain behind, `line` the outline, `solid` a full detail. */
type Layers = readonly (readonly ['fill' | 'line' | 'solid', string])[];

const SCREEN = 'M5 5h14a2 2 0 0 1 2 2v8.5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z';
const NOTEBOOK = 'M6 5h12a1.5 1.5 0 0 1 1.5 1.5v9h-15v-9A1.5 1.5 0 0 1 6 5z';
const UNIT =
  'M5 4.5h14A2 2 0 0 1 21 6.5v4A2 2 0 0 1 19 12.5H5A2 2 0 0 1 3 10.5v-4A2 2 0 0 1 5 4.5z';
const BAG = 'M5.6 9h12.8l-.9 10.2a1.4 1.4 0 0 1-1.4 1.3H7.9a1.4 1.4 0 0 1-1.4-1.3z';
const ROBOT = 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z';

/**
 * In the style of the ones of the Início: the same layers, weight and size. The PC is a notebook here, because in a small size
 * a screen on a foot is taken for the TV.
 */
const DRAWINGS: Record<string, Layers> = {
  'module:tv': [
    ['fill', SCREEN],
    ['line', `${SCREEN} M8.5 21h7 M12 17.5V21`],
    ['solid', 'M10.4 8.6l4.2 2.4-4.2 2.4z'],
  ],
  'module:pc': [
    ['fill', NOTEBOOK],
    ['line', `${NOTEBOOK} M2 15.5h20v1a2.5 2.5 0 0 1-2.5 2.5h-15A2.5 2.5 0 0 1 2 16.5z`],
    ['solid', 'M9.4 7.6l5.2 2.4-2.2.8-.9 2.2z'],
  ],
  'module:climate': [
    ['fill', UNIT],
    [
      'line',
      `${UNIT} M6.5 9.5h11 M7.5 15.5c0 1.8-1.2 1.8-1.2 3.6 M12 15.5V20 M16.5 15.5c0 1.8 1.2 1.8 1.2 3.6`,
    ],
  ],
  'module:vacuum': [
    ['fill', ROBOT],
    [
      'line',
      `${ROBOT} M6.2 9.2a6.5 6.5 0 0 1 11.6 0 M12 10.2a2.6 2.6 0 1 0 0 5.2 2.6 2.6 0 0 0 0-5.2z`,
    ],
    ['solid', 'M12 18.2m-1 0a1 1 0 1 0 2 0a1 1 0 1 0-2 0'],
  ],
  'module:shopping': [
    ['fill', BAG],
    ['line', `${BAG} M9.4 11V7.4a2.6 2.6 0 0 1 5.2 0V11`],
  ],
};

/** The icon of a module, the same one of the Início. The words beside it say which one it is. */
@Component({
  selector: 'app-module-icon',
  template: `
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      @for (layer of layers(); track $index) {
        <path [attr.d]="layer[1]" [class]="layer[0]" />
      }
    </svg>
  `,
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
    }
    path {
      fill: none;
      stroke: currentColor;
      stroke-width: 1.75;
      stroke-linecap: round;
      stroke-linejoin: round;
    }
    .fill,
    .solid {
      fill: currentColor;
      stroke: none;
    }
    .fill {
      fill-opacity: 0.18;
    }
  `,
})
export class ModuleIcon {
  readonly module = input.required<string>();
  protected readonly layers = computed(() => DRAWINGS[this.module()] ?? []);
}
