import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  afterNextRender,
  effect,
  inject,
  input,
  output,
  untracked,
  viewChild,
} from '@angular/core';
import type { PcPlaceRow } from '../data/pc-files-manager';
import { fileSize, onlyInCloud } from '../data/pc-files-trouble';
import { tick } from '../input/haptics';
import { PcIcon } from './pc-icon';

/** How long the finger stays on a row to start the selection, and how far it may shake meanwhile. */
export const HOLD_MS = 500;
const HOLD_SLOP_PX = 10;
/** The next page is asked for while the end of the list is this far below the screen. */
const NEAR_END = '600px';

const dates = new Intl.DateTimeFormat('pt-BR', { day: 'numeric', month: 'short', year: 'numeric' });

/**
 * The rows of a folder. A tap opens one, or marks it while the person selects; a long press (or the menu key) starts the
 * selection. The end of the list asks for more when it comes near, with a button for whoever does not scroll.
 */
@Component({
  selector: 'app-pc-files-list',
  imports: [PcIcon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <ul class="ui-group" [attr.aria-label]="label()">
      @for (row of rows(); track row.id) {
        <li>
          <button
            type="button"
            class="ui-row"
            [class.marked]="marked(row)"
            [attr.data-kind]="row.kind"
            [attr.aria-pressed]="selection() ? marked(row) : null"
            [attr.aria-disabled]="!selection() && !row.onPc ? 'true' : null"
            (pointerdown)="press($event, row)"
            (pointermove)="shake($event)"
            (pointerup)="release()"
            (pointercancel)="release()"
            (pointerleave)="release()"
            (contextmenu)="menu($event, row)"
            (click)="tap(row)"
          >
            <app-pc-icon [name]="row.kind === 'file' ? 'file' : 'folder'" />
            <span class="ui-row-text">
              <span class="ui-row-title name">{{ row.name }}</span>
              @if (about(row); as text) {
                <span class="ui-row-sub">{{ text }}</span>
              }
            </span>
            @if (selection()) {
              <span class="mark">
                @if (marked(row)) {
                  <app-pc-icon name="check" />
                }
              </span>
            } @else if (row.kind !== 'file' && row.onPc) {
              <app-pc-icon class="chevron" name="right" />
            }
          </button>
        </li>
      }
    </ul>
    @if (more()) {
      <button
        #end
        type="button"
        class="ui-btn block"
        [attr.data-action]="'more'"
        [attr.aria-busy]="loading()"
        (click)="ending.emit()"
        i18n="@@pc.files.list.more"
      >
        Mostrar Mais
      </button>
    }
  `,
  styleUrl: './files-list.css',
})
export class PcFilesList {
  readonly rows = input.required<readonly PcPlaceRow[]>();
  readonly label = input.required<string>();
  /** The marked rows; `null` while nothing is being selected. */
  readonly selection = input<ReadonlySet<string> | null>(null);
  readonly more = input(false);
  readonly loading = input(false);

  readonly opened = output<PcPlaceRow>();
  readonly held = output<PcPlaceRow>();
  /** The end of the list is near. */
  readonly ending = output<void>();

  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly end = viewChild<ElementRef<HTMLElement>>('end');
  private holding: ReturnType<typeof setTimeout> | undefined;
  private from: { readonly x: number; readonly y: number } | null = null;
  /** The long press already did what this touch had to do. */
  private spent = false;

  constructor() {
    inject(DestroyRef).onDestroy(() => this.release());
    const injector = inject(Injector);
    // A new watch after each page: an end that never left the screen would not be told again.
    effect((cleanup) => {
      this.rows();
      const end = this.end()?.nativeElement;
      if (!end || this.loading() || typeof IntersectionObserver !== 'function') return;
      const observer = new IntersectionObserver(
        (entries) => {
          if (entries.some(({ isIntersecting }) => isIntersecting)) this.ending.emit();
        },
        { rootMargin: `0px 0px ${NEAR_END} 0px` },
      );
      untracked(() => afterNextRender(() => observer.observe(end), { injector }));
      cleanup(() => observer.disconnect());
    });
  }

  /** The focus goes to the row, or to the one now in its place. `false`: there is none. */
  focusOn(id: string | null, index: number): boolean {
    const rows = this.rows();
    const named = id === null ? -1 : rows.findIndex((row) => row.id === id);
    const at = named >= 0 ? named : Math.min(index, rows.length - 1);
    const button = at < 0 ? null : this.buttons()[at];
    button?.focus({ preventScroll: true });
    button?.scrollIntoView?.({ block: 'nearest' });
    return Boolean(button);
  }

  /** The row that is on the screen for this item, or `null`. */
  show(id: string): void {
    const at = this.rows().findIndex((row) => row.id === id);
    if (at >= 0) this.buttons()[at]?.scrollIntoView?.({ block: 'nearest' });
  }

  protected marked(row: PcPlaceRow): boolean {
    return this.selection()?.has(row.id) ?? false;
  }

  protected about(row: PcPlaceRow): string {
    if (!row.onPc) return onlyInCloud();
    const time = Date.parse(row.modifiedAt);
    const date = Number.isNaN(time) ? '' : dates.format(time);
    return row.kind === 'file' ? [fileSize(row.size), date].filter(Boolean).join(' · ') : date;
  }

  protected tap(row: PcPlaceRow): void {
    if (this.spent) {
      this.spent = false;
      return;
    }
    if (!this.selection() && !row.onPc) return;
    this.opened.emit(row);
  }

  protected press(event: PointerEvent, row: PcPlaceRow): void {
    this.release();
    this.spent = false;
    if (!event.isPrimary || event.button !== 0) return;
    this.from = { x: event.clientX, y: event.clientY };
    this.holding = setTimeout(() => this.hold(row), HOLD_MS);
  }

  protected shake({ clientX, clientY }: PointerEvent): void {
    if (!this.from) return;
    if (Math.hypot(clientX - this.from.x, clientY - this.from.y) > HOLD_SLOP_PX) this.release();
  }

  protected release(): void {
    clearTimeout(this.holding);
    this.from = null;
  }

  /** The long press of Android, the other button of a mouse and the menu key of a keyboard. */
  protected menu(event: Event, row: PcPlaceRow): void {
    event.preventDefault();
    if (this.spent) return;
    const touching = this.from !== null;
    this.hold(row);
    // With no finger on the row no click follows.
    this.spent = touching;
  }

  private hold(row: PcPlaceRow): void {
    this.release();
    this.spent = true;
    tick();
    this.held.emit(row);
  }

  private buttons(): NodeListOf<HTMLButtonElement> {
    return this.host.nativeElement.querySelectorAll<HTMLButtonElement>('button.ui-row');
  }
}
