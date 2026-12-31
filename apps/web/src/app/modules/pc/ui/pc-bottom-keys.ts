import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  Injectable,
  InjectionToken,
  Injector,
  afterNextRender,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
  viewChild,
  viewChildren,
} from '@angular/core';
import { PcIcon, type PcIconName } from './pc-icon';
import { PressFx, type PressFxKind } from '../../../shared/ui/press-fx';
import { PC_KEYS_DESIGN, PcKeysOpen, type PcKeysPlace } from './pc-bottom-keys-state';

/** What a bottom key does; the shell decides how (a sheet, the page's keyboard, a sub-page). */
export type PcBottomKey = 'keyboard' | 'arrows' | 'shortcuts' | 'media' | 'clipboard' | 'gestures';

/** The 5 keys of the bottom bar, left to right. The menu shows whatever is not here. */
export const PC_BOTTOM_KEYS = new InjectionToken<readonly PcBottomKey[]>('PC_BOTTOM_KEYS', {
  providedIn: 'root',
  factory: () => ['keyboard', 'arrows', 'shortcuts', 'media', 'clipboard'],
});

/** The typing asks the bar of the PC screen to come back with its keys out. */
@Injectable({ providedIn: 'root' })
export class PcKeysRecall {
  private readonly asked = signal(false);
  readonly pending = this.asked.asReadonly();

  ask(): void {
    this.asked.set(true);
  }

  done(): void {
    this.asked.set(false);
  }
}

interface KeyLook {
  readonly icon: PcIconName;
  readonly fx: PressFxKind;
  readonly label: string;
}

export const PC_KEY_LOOK: Readonly<Record<PcBottomKey, KeyLook>> = {
  keyboard: { icon: 'keyboard', fx: 'keyboard', label: $localize`:@@pc.keys.keyboard:Teclado` },
  arrows: { icon: 'arrows', fx: 'pop', label: $localize`:@@pc.keys.arrows:Setas` },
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
 * The bottom bar of the PC remote: 5 round keys, icons only, with the TV press light. The key of something open (`opened`)
 * stays lit until it closes, like the TV keyboard key. An arrow puts the keys away and brings them back, as
 * `PC_KEYS_DESIGN` says, and the choice is remembered on the device. On the PC screen the page holds the state
 * (`collapsed`, `flip`), because the image grows with it; in landscape (`side`) the keys are a column on the right edge.
 */
@Component({
  selector: 'app-pc-bottom-keys',
  imports: [PcIcon, PressFx],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '[class.collapsible]': 'collapsible()',
    '[class.collapsed]': 'folded()',
    '[class.side]': 'side()',
    '[class.corner]': 'corner',
    '[class.bar]': '!corner',
    '(keydown.escape)': 'escape($event)',
  },
  template: `
    @if (corner || collapsible()) {
      <button
        #toggle
        type="button"
        class="toggle"
        [appPressFx]="corner ? 'pop' : arrow()"
        [pressHoldMs]="0"
        [attr.aria-controls]="arrowOnly() ? null : 'pc-bottom-keys-row'"
        [attr.aria-expanded]="!folded()"
        [attr.aria-label]="folded() ? showLabel : hideLabel"
        (click)="arrowOnly() ? called.emit() : fold(!folded())"
      >
        <!-- In the corner it is one arrow that turns; in the bar each direction has its drawing. -->
        <span class="turn"><app-pc-icon [name]="corner ? 'up' : arrow()" /></span>
      </button>
    }
    <div class="tray">
      @if (corner) {
        <span class="pill" aria-hidden="true"></span>
      }
      @if (!arrowOnly()) {
        <div
          id="pc-bottom-keys-row"
          class="keys"
          role="group"
          [attr.aria-label]="groupLabel"
          [attr.inert]="folded() ? '' : null"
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
      }
    </div>
  `,
  styleUrls: ['./pc-bottom-keys.css', './pc-bottom-keys-corner.css'],
})
export class PcBottomKeys {
  readonly keys = input.required<readonly PcBottomKey[]>();
  readonly disabled = input(false);
  readonly collapsible = input(false);
  readonly collapsed = input(false);
  readonly side = input(false);
  /** Only the arrow, with no row: the one the typing shows, whose tap is the caller's (`called`). */
  readonly arrowOnly = input(false);
  readonly called = output<void>();
  /** Keys that carry the first-visit dot. */
  readonly marked = input<readonly PcBottomKey[]>([]);
  /** Keys whose sheet, or the phone keyboard, is open now. */
  readonly opened = input<readonly PcBottomKey[]>([]);
  readonly chosen = output<PcBottomKey>();
  /** A finger touched a key: the page keeps the phone keyboard open through the blur that follows. */
  readonly pressing = output<PcBottomKey>();
  readonly flip = output<void>();

  protected readonly corner = inject(PC_KEYS_DESIGN) === 'corner';
  private readonly remembered = inject(PcKeysOpen);
  private readonly place = computed<PcKeysPlace>(() => (this.collapsible() ? 'screen' : 'mouse'));
  /** The keys are put away: on the screen the page says so, on the mouse only this bar knows. */
  protected readonly folded = computed(() =>
    this.collapsible() ? this.collapsed() : this.corner && !this.remembered.isOpen('mouse'),
  );
  private readonly toggle = viewChild<ElementRef<HTMLButtonElement>>('toggle');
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
    // A request made before this bar existed is not replayed.
    const recall = inject(PcKeysRecall);
    recall.done();
    const injector = inject(Injector);
    effect(() => {
      if (!recall.pending() || this.arrowOnly() || !this.collapsible()) return;
      untracked(() => {
        recall.done();
        if (this.folded()) this.fold(false);
        // After the render: until then the bar may still be out of sight, where it takes no focus.
        afterNextRender(() => this.toggle()?.nativeElement.focus({ preventScroll: true }), {
          injector,
        });
      });
    });
    // The page puts the keys away on every visit to the screen: the ones left open there come back.
    effect(() => {
      if (this.arrowOnly() || !this.corner || this.place() !== 'screen') return;
      untracked(() => {
        if (this.remembered.isOpen('screen') === this.collapsed()) this.flip.emit();
      });
    });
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

  protected fold(away: boolean): void {
    if (this.corner) this.remembered.set(this.place(), !away);
    if (this.collapsible()) this.flip.emit();
  }

  /** Esc with the focus in the open row closes it; closed, or with the arrows open over the page, Esc belongs to the page. */
  protected escape(event: Event): void {
    if (!this.corner || this.folded() || this.opened().includes('arrows')) return;
    event.preventDefault();
    event.stopPropagation();
    // The keys are about to be inert: the focus goes to what brings them back.
    this.toggle()?.nativeElement.focus({ preventScroll: true });
    this.fold(true);
  }
}
