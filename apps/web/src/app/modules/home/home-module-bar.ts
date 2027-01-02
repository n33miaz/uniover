import { NgTemplateOutlet } from '@angular/common';
import {
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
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
import { drawnAt, glide, slideFrom, stopSlide } from './home-slide';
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
  /** Nobody knows yet if this module works here: its place is kept, empty. */
  readonly waiting?: boolean;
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
  /** How far from the middle of the icon the finger is. */
  readonly grab: Point;
}

interface Point {
  readonly x: number;
  readonly y: number;
}

const clamp = (value: number, least: number, most: number) =>
  Math.max(least, Math.min(most, value));

/**
 * The bar with every module, at the bottom of the home. The current icon grows to icon and name; a tap brings a card. An
 * icon held and then dragged leaves the row and follows the finger, over everything; its place stays open and changes while
 * the neighbours slide. The order is told once, at the release, when the icon glides to its place.
 */
@Component({
  selector: 'app-home-module-bar',
  imports: [ModuleAppIcon, NgTemplateOutlet],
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
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly motion = inject(PrefersReducedMotion);
  private readonly list = viewChild.required<ElementRef<HTMLElement>>('list');
  private readonly hand = viewChild<ElementRef<HTMLElement>>('hand');

  /** The icons on the screen: during a drag, in the order that will be told. */
  protected readonly shown = linkedSignal(() => this.items());
  protected readonly dragging = signal<string | null>(null);
  /** The icon out of the row: while it is dragged, and on its way to its place after that. */
  protected readonly held = signal<string | null>(null);
  protected readonly heldItem = computed(
    () => this.shown().find((item) => item.id === this.held()) ?? null,
  );
  protected readonly more = signal({ before: false, after: false });

  private press: Press | null = null;
  private x = 0;
  private y = 0;
  private landing: Animation | null = null;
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
        // The place of the icon in the hand is empty.
        if (item.dataset['id'] === this.held()) continue;
        if (from !== undefined && !this.motion.reduced()) slideFrom(item, from, 'base');
      }
      this.drag();
      // The place may have changed since the icon left for it.
      if (this.landing) this.land();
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
    on('pointercancel', (event) => this.up(event, true));
    // A finger starts captured by its icon; only the loss of our own capture ends the drag.
    on('lostpointercapture', (event) => {
      if (event.target === list) this.up(event, true);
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
      this.landing?.cancel();
    });
  }

  private down(event: PointerEvent): void {
    if (this.press) return;
    this.dragged = false;
    const item = (event.target as Element).closest<HTMLElement>('[data-id]');
    const id = item?.dataset['id'];
    const pressed = this.shown().find((other) => other.id === id);
    const movable = pressed && !pressed.waiting ? pressed.group : null;
    if (!item || id === undefined || movable === null || event.button !== 0) return;
    this.landed();
    this.x = event.clientX;
    this.y = event.clientY;
    const middle = this.middleOf(item);
    this.press = {
      id,
      pointer: event.pointerId,
      x: event.clientX,
      mouse: event.pointerType === 'mouse',
      grab: { x: event.clientX - middle.x, y: event.clientY - middle.y },
    };
    this.hold = setTimeout(() => this.begin(), HOLD_MS);
  }

  private move(event: PointerEvent): void {
    const press = this.press;
    if (press?.pointer !== event.pointerId) return;
    this.x = event.clientX;
    this.y = event.clientY;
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
    this.held.set(press.id);
    this.afterDrawing(() => this.drag());
    this.frame = requestAnimationFrame(() => this.scrollAtEdge());
  }

  private up(event: PointerEvent, cancelled = false): void {
    const press = this.press;
    if (press?.pointer !== event.pointerId) return;
    const moving = this.dragging() !== null;
    this.letGo();
    if (!moving) return;
    this.dragged = true;
    if (cancelled) this.shown.set(this.items());
    this.afterDrawing(() => this.land());
    const ids = this.items().map(({ id }) => id);
    if (this.shown().some(({ id }, at) => id !== ids[at])) this.tell(press.id);
  }

  /** The gesture is over. */
  private letGo(): void {
    clearTimeout(this.hold);
    cancelAnimationFrame(this.frame);
    this.press = null;
    this.dragging.set(null);
  }

  /** The icon in the hand glides to its place in the row, from wherever it is drawn. */
  private land(): void {
    const hand = this.hand()?.nativeElement;
    const item = this.item(this.held());
    if (!hand || !item || this.motion.reduced()) return this.landed();
    const { left, top } = hand.getBoundingClientRect();
    const from = this.inHost({ x: left, y: top });
    this.landing?.cancel();
    const to = this.inHost(this.middleOf(item));
    // Already there under the glide: when it ends nothing shows the icon where it was released.
    hand.style.translate = to;
    const landing = glide(hand, from, to);
    this.landing = landing;
    if (!landing) return this.landed();
    landing.onfinish = () => this.landed();
  }

  /** The icon is in the row again. */
  private landed(): void {
    this.landing?.cancel();
    this.landing = null;
    this.held.set(null);
  }

  /** Where the place of the item is on the screen, whatever moves it meanwhile. */
  private placeOf(item: HTMLElement): number {
    const list = this.list().nativeElement;
    return drawnAt(list) + list.clientLeft - list.scrollLeft + item.offsetLeft;
  }

  /** The middle of the icon when the item is in its place; the press that shrinks it does not move it. */
  private middleOf(item: HTMLElement): Point {
    const { top, height } = item.querySelector('.icon')!.getBoundingClientRect();
    return { x: this.placeOf(item) + item.offsetWidth / 2, y: top + height / 2 };
  }

  /** A point of the screen, as the `translate` of the icon in the hand. */
  private inHost({ x, y }: Point): string {
    const host = this.host.getBoundingClientRect();
    return `${x - host.left}px ${y - host.top}px`;
  }

  /**
   * Puts the icon under the finger and opens its place where it would land. Its middle never leaves the bar, so at most half
   * of it is outside, nor the icons of its group, so it never stops over one that cannot give its place.
   */
  private drag(): void {
    const press = this.press;
    const item = press && this.dragging() !== null ? this.item(press.id) : undefined;
    const hand = this.hand()?.nativeElement;
    if (!press || !item || !hand) return;
    const bar = this.list().nativeElement.parentElement!.getBoundingClientRect();
    const half = item.querySelector<HTMLElement>('.icon')!.offsetWidth / 2;
    const group = this.groupOf(press.id);
    const first = group[0] ?? item;
    const last = group[group.length - 1] ?? item;
    const x = clamp(
      this.x - press.grab.x,
      Math.max(bar.left + half, this.placeOf(first)),
      Math.min(bar.right - half, this.placeOf(last) + last.offsetWidth),
    );
    hand.style.translate = this.inHost({
      x,
      y: clamp(this.y - press.grab.y, bar.top, bar.bottom),
    });
    // A neighbour gives its place when the edge of the dragged item passes its middle: it is never under the icon.
    const passed = (other: Element | null, side: -1 | 1) => {
      if (!other) return false;
      const neighbour = other as HTMLElement;
      const edge = x + (side * item.offsetWidth) / 2;
      return (edge - this.placeOf(neighbour) - neighbour.offsetWidth / 2) * side > 0;
    };
    // The next drawing comes back here, so a fast finger passes several neighbours.
    if (passed(item.nextElementSibling, 1)) this.step(press.id, 1);
    else if (passed(item.previousElementSibling, -1)) this.step(press.id, -1);
  }

  /** The items that can change places with this one, and itself. */
  private groupOf(id: string): HTMLElement[] {
    const shown = this.shown();
    const group = shown.find((item) => item.id === id)?.group;
    const ids = new Set(shown.filter((item) => item.group === group).map((item) => item.id));
    return this.itemsDrawn().filter((item) => ids.has(item.dataset['id'] ?? ''));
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
