import {
  ChangeDetectionStrategy,
  Component,
  InjectionToken,
  computed,
  effect,
  input,
  output,
  untracked,
  viewChildren,
} from '@angular/core';
import { PcIcon, type PcIconName } from './pc-icon';
import { PressFx, type PressFxKind } from '../../../shared/ui/press-fx';

/** What a bottom key does; the shell decides how (a sheet, the page's keyboard, a sub-page). */
export type PcBottomKey = 'keyboard' | 'shortcuts' | 'media' | 'clipboard' | 'gestures';

/** The 4 keys of the bottom bar, left to right. The menu shows whatever is not here. */
export const PC_BOTTOM_KEYS = new InjectionToken<readonly PcBottomKey[]>('PC_BOTTOM_KEYS', {
  providedIn: 'root',
  factory: () => ['keyboard', 'shortcuts', 'media', 'clipboard'],
});

interface KeyLook {
  readonly icon: PcIconName;
  readonly fx: PressFxKind;
  readonly label: string;
}

export const PC_KEY_LOOK: Readonly<Record<PcBottomKey, KeyLook>> = {
  keyboard: { icon: 'keyboard', fx: 'keyboard', label: $localize`:@@pc.keys.keyboard:Teclado` },
  shortcuts: { icon: 'shortcuts', fx: 'pop', label: $localize`:@@pc.keys.shortcuts:Atalhos` },
  media: { icon: 'media', fx: 'pop', label: $localize`:@@pc.keys.media:Mídia` },
  clipboard: {
    icon: 'clipboard',
    fx: 'pop',
    label: $localize`:@@pc.keys.clipboard:Transferência`,
  },
  gestures: { icon: 'gestures', fx: 'pop', label: $localize`:@@pc.keys.gestures:Gestos` },
};

/** Every action that has a bottom key, in the order of `PC_KEY_LOOK`; whatever the bar leaves out goes to the menu. */
export const PC_ALL_KEYS = Object.keys(PC_KEY_LOOK) as readonly PcBottomKey[];

/**
 * The bottom bar of the PC remote: 4 round keys, icons only, with the TV press light. The key of something open (`opened`)
 * stays lit until it closes, like the TV keyboard key. On the PC screen it slides down out of the way
 * (`collapsed`) and a small arrow brings it back; in landscape (`side`) it becomes a column on the right edge.
 */
@Component({
  selector: 'app-pc-bottom-keys',
  imports: [PcIcon, PressFx],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '[class.collapsible]': 'collapsible()',
    '[class.collapsed]': 'collapsed()',
    '[class.side]': 'side()',
  },
  template: `
    @if (collapsible()) {
      <button
        type="button"
        class="toggle"
        [appPressFx]="arrow()"
        [attr.aria-expanded]="!collapsed()"
        [attr.aria-label]="collapsed() ? showLabel : hideLabel"
        (click)="flip.emit()"
      >
        <app-pc-icon [name]="arrow()" />
      </button>
    }
    <div class="tray">
      <div
        class="keys"
        role="group"
        [attr.aria-label]="groupLabel"
        [attr.inert]="collapsed() ? '' : null"
      >
        @for (key of keys(); track key) {
          <button
            #keyLight
            type="button"
            class="key"
            [class.open]="opened().includes(key)"
            [attr.aria-expanded]="opened().includes(key)"
            [attr.data-key]="key"
            [class.fresh]="marked().includes(key)"
            [attr.aria-label]="look[key].label"
            [appPressFx]="look[key].fx"
            [disabled]="disabled()"
            (pointerdown)="pressing.emit(key)"
            (click)="chosen.emit(key)"
          >
            <span class="round"><app-pc-icon [name]="look[key].icon" /></span>
            <span class="label ui-visually-hidden">{{ look[key].label }}</span>
          </button>
        }
      </div>
    </div>
  `,
  styleUrl: './pc-bottom-keys.css',
})
export class PcBottomKeys {
  readonly keys = input.required<readonly PcBottomKey[]>();
  readonly disabled = input(false);
  readonly collapsible = input(false);
  readonly collapsed = input(false);
  readonly side = input(false);
  /** Keys that carry the first-visit dot. */
  readonly marked = input<readonly PcBottomKey[]>([]);
  /** Keys whose sheet, or the phone keyboard, is open now. */
  readonly opened = input<readonly PcBottomKey[]>([]);
  readonly chosen = output<PcBottomKey>();
  /** A finger touched a key: the page keeps the phone keyboard open through the blur that follows. */
  readonly pressing = output<PcBottomKey>();
  readonly flip = output<void>();

  private readonly keyLights = viewChildren('keyLight', { read: PressFx });

  protected readonly look = PC_KEY_LOOK;
  /** The arrow points where the bar will go: up/left brings it back, down/right puts it away. */
  protected readonly arrow = computed<'up' | 'down' | 'left' | 'right'>(() =>
    this.side() ? (this.collapsed() ? 'left' : 'right') : this.collapsed() ? 'up' : 'down',
  );
  protected readonly groupLabel = $localize`:@@pc.keys.group:Teclas do PC`;
  protected readonly showLabel = $localize`:@@pc.keys.show:Mostrar as teclas`;
  protected readonly hideLabel = $localize`:@@pc.keys.hide:Esconder as teclas`;

  constructor() {
    // What the key opened has closed: the light of the tap goes with it, even before its own time is over.
    let before: readonly PcBottomKey[] = [];
    effect(() => {
      const opened = this.opened();
      untracked(() => {
        for (const key of before) {
          if (!opened.includes(key)) this.keyLights()[this.keys().indexOf(key)]?.unlight();
        }
      });
      before = opened;
    });
  }
}
