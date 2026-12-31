import { DOCUMENT } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  computed,
  effect,
  inject,
  input,
  untracked,
} from '@angular/core';
import { PressFx } from '../../../shared/ui/press-fx';
import { PcStore } from '../data/pc-store';
import { PcArrowsOpen } from './pc-arrows-open';
import type { PcKeysPlace } from './pc-bottom-keys-state';
import { PcIcon } from './pc-icon';
import { PcKeySender } from './pc-key-sender';
import { PcRepeat } from './pc-repeat';

const ARROWS = [
  { key: 'UP', side: 'up', label: $localize`:@@pc.key.up:Seta para cima` },
  { key: 'LEFT', side: 'left', label: $localize`:@@pc.key.left:Seta para a esquerda` },
  { key: 'DOWN', side: 'down', label: $localize`:@@pc.key.down:Seta para baixo` },
  { key: 'RIGHT', side: 'right', label: $localize`:@@pc.key.right:Seta para a direita` },
] as const;

/** How long (ms) the light of an arrow stays after the finger and how long it takes to fade: short, as on the TV ring. */
const LIGHT_HOLD_MS = 120;
const LIGHT_FADE_MS = 180;

/**
 * The arrows of the PC over the lower part of the page, with no phone keyboard: the ring of the TV remote with Enter in the
 * middle, Esc and Tab beside it. The bottom key `arrows` opens and closes it (`PcArrowsOpen`). Each tab holds one, over its
 * own surface; only the buttons take the touch, so what is around them still works.
 */
@Component({
  selector: 'app-pc-arrow-pad',
  imports: [PcIcon, PcRepeat, PressFx],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '[class.open]': 'shown()',
    '[class.side]': 'side()',
    '(document:keydown.escape)': 'escape($event)',
  },
  template: `
    @if (shown()) {
      <div
        class="arrows ui-rise"
        data-arrow-pad
        role="group"
        aria-label="Setas"
        i18n-aria-label="@@pc.keys.arrows"
        [animate.leave]="'leaving'"
      >
        <button
          type="button"
          class="round-key"
          appPressFx
          [attr.data-key]="'ESCAPE'"
          aria-label="Esc (Escape)"
          i18n-aria-label="@@pc.key.escape"
          [disabled]="!store.canSend()"
          (click)="sender.press('ESCAPE')"
        >
          {{ escapeText }}
        </button>
        <div class="ring">
          <div class="disk">
            @for (arrow of arrows; track arrow.key) {
              <button
                type="button"
                [class]="'seg ' + arrow.side"
                [appPressFx]="arrow.side"
                [pressHoldMs]="lightHoldMs"
                [pressFadeMs]="lightFadeMs"
                [attr.data-key]="arrow.key"
                [attr.aria-label]="arrow.label"
                [disabled]="!store.canSend()"
                (appPcRepeat)="sender.press(arrow.key)"
                [batched]="sender.batched()"
                (repeatMany)="sender.repeat(arrow.key, $event)"
                [repeatSkip]="sender.busy()"
              >
                <span class="glyph"><app-pc-icon [name]="arrow.side" /></span>
              </button>
            }
          </div>
          <button
            type="button"
            class="enter primary"
            appPressFx
            [attr.data-key]="'ENTER'"
            aria-label="Enter"
            i18n-aria-label="@@pc.key.enter"
            [disabled]="!store.canSend()"
            (click)="sender.press('ENTER')"
          >
            <app-pc-icon name="enter" />
          </button>
        </div>
        <button
          type="button"
          class="round-key"
          appPressFx
          [attr.data-key]="'TAB'"
          aria-label="Tab"
          i18n-aria-label="@@pc.key.tab"
          [disabled]="!store.canSend()"
          (click)="sender.press('TAB')"
        >
          {{ tabText }}
        </button>
      </div>
    }
  `,
  styleUrls: ['./press-light.css', './pc-arrow-pad.css'],
})
export class PcArrowPad {
  /** The tab it belongs to: open or closed is remembered for each one apart. */
  readonly place = input.required<PcKeysPlace>();
  /** The phone keyboard is open: the action bar and its own panel of keys take over, and the pad closes. */
  readonly typing = input(false);
  /** The page is out of sight, or the bottom key that closes the pad is: it is not drawn, and stays as it was left. */
  readonly off = input(false);
  /** The phone lies sideways: the pad stands beside the column of keys. */
  readonly side = input(false);

  protected readonly store = inject(PcStore);
  protected readonly sender = inject(PcKeySender);
  private readonly opened = inject(PcArrowsOpen);
  private readonly doc = inject(DOCUMENT);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  protected readonly shown = computed(
    () => !this.off() && !this.typing() && this.opened.isOpen(this.place()),
  );
  protected readonly arrows = ARROWS;
  protected readonly lightHoldMs = LIGHT_HOLD_MS;
  protected readonly lightFadeMs = LIGHT_FADE_MS;
  protected readonly escapeText = 'Esc';
  protected readonly tabText = 'Tab';

  constructor() {
    effect(() => {
      if (!this.typing()) return;
      untracked(() => {
        if (this.opened.isOpen(this.place())) this.opened.set(this.place(), false);
      });
    });
  }

  /** Esc of a physical keyboard closes the pad, unless a sheet is open over the page: then it is the sheet's. */
  protected escape(event: Event): void {
    if (!this.shown() || event.defaultPrevented || this.doc.querySelector('dialog[open]')) return;
    event.preventDefault();
    if (this.host.nativeElement.contains(this.doc.activeElement)) this.focusOpener();
    this.opened.set(this.place(), false);
  }

  /** The buttons are about to go: the focus moves to the key that opened them, or to the arrow while the row is put away. */
  private focusOpener(): void {
    for (const opener of ['[data-key="arrows"]', '.toggle']) {
      const button = this.doc.querySelector<HTMLElement>(`app-pc-bottom-keys ${opener}`);
      button?.focus({ preventScroll: true });
      if (button && this.doc.activeElement === button) return;
    }
  }
}
