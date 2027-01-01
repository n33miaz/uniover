import {
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  afterNextRender,
  effect,
  inject,
  input,
  linkedSignal,
  output,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { ModuleIcon } from '../../core/modules/module-registry';
import { PrefersReducedMotion } from '../../shared/ui/prefers-reduced-motion';
import type { HomeCardState } from './home-card-state';
import { drawnAt, slideFrom, stopSlide } from './home-slide';
import { ModuleAppIcon } from './module-app-icon';

/** One icon of the bar. */
export interface HomeBarItem {
  readonly id: string;
  readonly title: string;
  readonly icon: ModuleIcon;
  readonly planned: boolean;
  readonly state: HomeCardState | null;
  /** An icon changes places only inside its group; `null` is fixed. */
  readonly group: string | null;
}

/** An order somebody chose: every icon of the bar, and the one that moved. */
export interface HomeBarOrder {
  readonly ids: readonly string[];
  readonly moved: string;
}

/** How long a finger holds an icon before it can be dragged. */
export const HOLD_MS = 350;
/** A finger that moves this much before that is scrolling. */
const SLOP = 8;
/** So close to the end of the bar, a dragged icon makes it scroll, this much at each frame. */
const EDGE = 36;
const SCROLL_STEP = 6;

interface Press {
  readonly id: string;
  readonly pointer: number;
  readonly x: number;
  readonly mouse: boolean;
  /** Where inside the icon the finger is. */
  readonly grab: number;
}

/**
 * The bar with every module, at the bottom of the home. The current icon grows to icon and name; a tap brings a card. An
 * icon held and then dragged changes places while its neighbours slide, and the order is told once, at the release.
 */
@Component({
  selector: 'app-home-module-bar',
  imports: [ModuleAppIcon],
  templateUrl: './home-module-bar.html',
  styleUrls: ['../../shared/ui/edge-fade.css', './home-module-bar.css'],
  host: { '(window:resize)': 'showCurrent()' },
})
export class HomeModuleBar {
  readonly items = input.required<readonly HomeBarItem[]>();
  readonly current = input.required<string | null>();
  readonly chosen = output<string>();
  readonly ordered = output<HomeBarOrder>();

  private readonly injector = inject(Injector);
  private readonly motion = inject(PrefersReducedMotion);
  private readonly list = viewChild.required<ElementRef<HTMLElement>>('list');

  /** The icons on the screen: during a drag, in the order that will be told. */
  protected readonly shown = linkedSignal(() => this.items());
  protected readonly dragging = signal<string | null>(null);
  protected readonly more = signal({ before: false, after: false });

  private press: Press | null = null;
  private x = 0;
  private hold: ReturnType<typeof setTimeout> | undefined;
  private frame = 0;
  /** The finger that just left was dragging: the click that follows is not a tap. */
  private dragged = false;

  constructor() {
    let drawn: string | undefined;
    // Runs before the new drawing: the icons are still where the eye saw them.
    effect(() => {
      const now = `${this.current()}|${this.shown()
        .map((item) => item.id)
        .join()}`;
      const first = drawn === undefined;
      const same = now === drawn;
      drawn = now;
      if (!same)
        untracked(() => (first ? this.afterDrawing(() => this.showCurrent()) : this.slide()));
    });
    afterNextRender(() => this.listen());
  }

  protected labelOf({ title, state }: HomeBarItem): string {
    return state ? $localize`:@@home.bar.with-state:${title}:title:: ${state.label}:state:` : title;
  }

  protected tap(event: MouseEvent, id: string): void {
    // A key press is a click without a pointer.
    if (this.dragged && event.detail !== 0) return;
    this.chosen.emit(id);
  }

  protected key(event: KeyboardEvent, id: string): void {
    if (!event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    if (this.dragging() !== null || !this.step(id, event.key === 'ArrowLeft' ? -1 : 1)) return;
    this.tell(id);
    // The icon went to another place of the document, and the focus is lost on the way.
    this.afterDrawing(() => {
      const item = this.item(id);
      item?.querySelector('button')?.focus({ preventScroll: true });
      item?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    });
  }

  /** Says which ends of the bar hide icons. */
  protected scrolled(): void {
    const { scrollLeft, scrollWidth, clientWidth } = this.list().nativeElement;
    const before = scrollLeft > 1;
    const after = scrollLeft < scrollWidth - clientWidth - 1;
    const more = this.more();
    if (more.before !== before || more.after !== after) this.more.set({ before, after });
  }

  /** The current icon in the middle of the bar, or as near as its ends allow. */
  protected showCurrent(): void {
    const list = this.list().nativeElement;
    const item = this.item(this.current());
    if (item && this.dragging() === null) {
      list.scrollLeft = item.offsetLeft - (list.clientWidth - item.offsetWidth) / 2;
    }
    this.scrolled();
  }

  private item(id: string | null): HTMLElement | undefined {
    return this.itemsDrawn().find((item) => item.dataset['id'] === id);
  }

  private itemsDrawn(): HTMLElement[] {
    return Array.from(this.list().nativeElement.children) as HTMLElement[];
  }

  private afterDrawing(run: () => void): void {
    afterNextRender(run, { injector: this.injector });
  }

  private slide(): void {
    const before = new Map(this.itemsDrawn().map((item) => [item.dataset['id'], drawnAt(item)]));
    this.afterDrawing(() => {
      const items = this.itemsDrawn();
      items.forEach(stopSlide);
      this.showCurrent();
      for (const item of items) {
        const from = before.get(item.dataset['id']);
        // The dragged icon is where the finger is.
        if (item.dataset['id'] === this.dragging()) continue;
        if (from !== undefined && !this.motion.reduced()) slideFrom(item, from, 'base');
      }
      this.drag();
    });
  }

  /** Changes places with the neighbour, if it is of the same group. */
  private step(id: string, delta: -1 | 1): boolean {
    const items = [...this.shown()];
    const from = items.findIndex((item) => item.id === id);
    const item = items[from];
    const other = items[from + delta];
    if (!item || item.group === null || other?.group !== item.group) return false;
    [items[from], items[from + delta]] = [other, item];
    this.shown.set(items);
    return true;
  }

  private tell(moved: string): void {
    this.ordered.emit({ ids: this.shown().map((item) => item.id), moved });
  }

  private listen(): void {
    const list = this.list().nativeElement;
    const stop = new AbortController();
    const on = <K extends keyof HTMLElementEventMap>(
      type: K,
      run: (event: HTMLElementEventMap[K]) => void,
    ) => list.addEventListener(type, run, { signal: stop.signal, passive: false });
    on('pointerdown', (event) => this.down(event));
    on('pointermove', (event) => this.move(event));
    on('pointerup', (event) => this.up(event));
    on('pointercancel', (event) => this.up(event));
    // A finger starts captured by its icon; only the loss of our own capture ends the drag.
    on('lostpointercapture', (event) => {
      if (event.target === list) this.up(event);
    });
    // From the hold on, the finger moves the icon and not the page or the bar.
    on('touchmove', (event) => {
      if (this.dragging() !== null && event.cancelable) event.preventDefault();
    });
    // The menu of a long press would end the gesture.
    on('contextmenu', (event) => {
      if (this.press && !this.press.mouse) event.preventDefault();
    });
    this.injector.get(DestroyRef).onDestroy(() => {
      stop.abort();
      this.letGo();
    });
  }

  private down(event: PointerEvent): void {
    if (this.press) return;
    this.dragged = false;
    const item = (event.target as Element).closest<HTMLElement>('[data-id]');
    const id = item?.dataset['id'];
    const movable = this.shown().find((other) => other.id === id)?.group ?? null;
    if (!item || id === undefined || movable === null || event.button !== 0) return;
    this.x = event.clientX;
    this.press = {
      id,
      pointer: event.pointerId,
      x: event.clientX,
      mouse: event.pointerType === 'mouse',
      grab: event.clientX - this.placeOf(item),
    };
    this.hold = setTimeout(() => this.begin(), HOLD_MS);
  }

  private move(event: PointerEvent): void {
    const press = this.press;
    if (press?.pointer !== event.pointerId) return;
    this.x = event.clientX;
    if (this.dragging() !== null) return this.drag();
    if (Math.abs(event.clientX - press.x) < SLOP) return;
    // A mouse does not scroll by dragging, so it has nothing to wait for.
    if (press.mouse) this.begin();
    else this.letGo();
  }

  private begin(): void {
    const press = this.press;
    if (!press || this.dragging() !== null) return;
    clearTimeout(this.hold);
    // The list holds the pointer: an icon that changes places leaves the document for a moment and would lose it.
    this.list().nativeElement.setPointerCapture?.(press.pointer);
    this.dragging.set(press.id);
    this.drag();
    this.frame = requestAnimationFrame(() => this.scrollAtEdge());
  }

  private up(event: PointerEvent): void {
    const press = this.press;
    if (press?.pointer !== event.pointerId) return;
    const moving = this.dragging() !== null;
    const item = this.item(press.id);
    const from = item && drawnAt(item);
    this.letGo();
    if (!moving) return;
    this.dragged = true;
    if (item && from !== undefined && !this.motion.reduced()) slideFrom(item, from, 'base');
    const ids = this.items().map(({ id }) => id);
    if (this.shown().some(({ id }, at) => id !== ids[at])) this.tell(press.id);
  }

  /** The gesture is over: the icon goes to its place. */
  private letGo(): void {
    clearTimeout(this.hold);
    cancelAnimationFrame(this.frame);
    const item = this.press && this.item(this.press.id);
    if (item) item.style.translate = '';
    this.press = null;
    this.dragging.set(null);
  }

  /** Where the place of the item is on the screen, whatever moves it meanwhile. */
  private placeOf(item: HTMLElement): number {
    const list = this.list().nativeElement;
    return drawnAt(list) + list.clientLeft - list.scrollLeft + item.offsetLeft;
  }

  /** Puts the dragged icon under the finger and changes places when its middle passes the middle of a neighbour. */
  private drag(): void {
    const press = this.press;
    const item = press && this.dragging() !== null ? this.item(press.id) : undefined;
    if (!press || !item) return;
    const left = this.x - press.grab;
    item.style.translate = `${left - this.placeOf(item)}px 0`;
    const middle = left + item.offsetWidth / 2;
    const passed = (other: Element | null, side: -1 | 1) => {
      if (!other) return false;
      const neighbour = other as HTMLElement;
      return (middle - this.placeOf(neighbour) - neighbour.offsetWidth / 2) * side > 0;
    };
    // The next drawing comes back here, so a fast finger passes several neighbours.
    if (passed(item.nextElementSibling, 1)) this.step(press.id, 1);
    else if (passed(item.previousElementSibling, -1)) this.step(press.id, -1);
  }

  private scrollAtEdge(): void {
    if (this.dragging() === null) return;
    const list = this.list().nativeElement;
    const { left, right } = list.getBoundingClientRect();
    const way = this.x < left + EDGE ? -1 : this.x > right - EDGE ? 1 : 0;
    const before = list.scrollLeft;
    if (way) list.scrollLeft += way * SCROLL_STEP;
    if (list.scrollLeft !== before) this.drag();
    this.frame = requestAnimationFrame(() => this.scrollAtEdge());
  }
}
