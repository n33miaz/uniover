import { NgComponentOutlet } from '@angular/common';
import {
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  Type,
  afterNextRender,
  computed,
  effect,
  inject,
  input,
  output,
  reflectComponentType,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import { ModuleIcon } from '../../core/modules/module-registry';
import { PrefersReducedMotion } from '../../shared/ui/prefers-reduced-motion';
import type { HomeCardControls } from './home-card-controls';
import type { HomeCardState } from './home-card-state';
import { HomeGlyph } from './home-glyph';
import { HomeLight } from './home-light';
import { type DeckPose, poseAt, stopsOf } from './home-deck-pose';
import { drawnAt, slideFrom, slideThrough, stopSlide } from './home-slide';
import { HomeSoonBadge } from './home-soon-badge';
import { ModuleAppIcon } from './module-app-icon';

/** One card of the home, ready to draw. */
export interface HomeCard {
  readonly id: string;
  readonly title: string;
  readonly icon: ModuleIcon;
  /** Where the button goes; `null` for a module without a screen, which has no button. */
  readonly path: string | null;
  readonly openLabel: string;
  readonly soon: boolean;
  readonly note: string | null;
  readonly state: HomeCardState | null;
  /** Its controls name the device and say how it is: the card does not say it a second time. */
  readonly stateInControls: boolean;
  /** What the module is for, in a card without controls. */
  readonly about: string | null;
  readonly controls: HomeCardControls | null;
}

/** The component with the controls of a card. */
interface LoadedControls {
  readonly type: Type<unknown>;
  /** It declares the input `current`. */
  readonly follows: boolean;
}

/** A finger that moved less than this has not chosen a direction yet. */
const SLOP = 8;
/** How much of the card, or how fast (px/ms), makes a swipe change it. */
const SWIPE_PART = 0.18;
const FLING = 0.4;
/** Past the first and the last card the finger pulls with this much of its way. */
const PULL = 0.25;
/** The light comes in over this time: while it does, it goes with the current card, as the same lap. */
const LIGHT_BEGINS_MS = 1_000;

interface Swipe {
  readonly pointer: number;
  readonly x: number;
  readonly y: number;
  /** How far from its place the track was when the finger came: it may have been sliding. */
  readonly offset: number;
  /** From one card to the next, in px. */
  readonly stride: number;
  moved: boolean;
  last: { x: number; at: number; speed: number };
}

/**
 * Where the finger and the arrows are not for the cards: a window that the controls opened, which covers them, and a field
 * in which they select and move through the text.
 */
export const OWN_GESTURES = 'dialog, input, textarea, select, [contenteditable]';

const poseOfCard = ({ scale, opacity }: DeckPose) => ({ scale: `${scale}`, opacity: `${opacity}` });
const poseOfIcon = ({ shift, tilt }: DeckPose) => ({
  translate: `${shift}px 0`,
  rotate: `${tilt}deg`,
});

/**
 * The large cards of the home, one at a time in the middle, with the edges of its neighbours. The card follows the finger
 * sideways and slides to its place, and each one grows and clears as it gets to the middle; up and down the page scrolls.
 * Cards that are not the current one are `inert`.
 */
@Component({
  selector: 'app-home-deck',
  imports: [HomeGlyph, HomeSoonBadge, ModuleAppIcon, NgComponentOutlet, RouterLink],
  templateUrl: './home-deck.html',
  styleUrl: './home-deck.css',
})
export class HomeDeck {
  readonly cards = input.required<readonly HomeCard[]>();
  readonly current = input.required<string | null>();
  /** Somebody asks for this card. */
  readonly chosen = output<string>();
  /** Somebody opened the module of this card. */
  readonly opened = output<string>();

  private readonly injector = inject(Injector);
  private readonly motion = inject(PrefersReducedMotion);
  private readonly light = inject(HomeLight);
  private readonly track = viewChild.required<ElementRef<HTMLElement>>('track');

  protected readonly at = computed(() =>
    Math.max(
      0,
      this.cards().findIndex((card) => card.id === this.current()),
    ),
  );
  protected readonly previous = computed(() => this.cards()[this.at() - 1] ?? null);
  protected readonly next = computed(() => this.cards()[this.at() + 1] ?? null);
  /** The card with the light going around it; it goes around once and leaves. */
  protected readonly lit = signal<string | null>(null);

  /** The controls that came, by card; `null` for the ones that could not be loaded. */
  protected readonly loaded = signal<ReadonlyMap<string, LoadedControls | null>>(new Map());
  private readonly asked = new Set<string>();

  private litAt = 0;
  private swipe: Swipe | null = null;
  /** The finger that just left was swiping: the click that follows is not a tap. */
  private swiped = false;

  constructor() {
    let shown: string | null = null;
    // Runs before the new card is drawn: the track is still where the eye saw it.
    effect(() => {
      const id = this.current();
      const before = shown;
      shown = id;
      if (id === null || id === before) return;
      untracked(() => {
        if (before !== null) this.slide();
        const moves = this.lit() !== null && Date.now() - this.litAt < LIGHT_BEGINS_MS;
        if (!moves && !this.light.take()) return;
        if (!moves) this.litAt = Date.now();
        this.lit.set(id);
      });
    });
    // The controls of the current card, once the home is drawn.
    effect(() => {
      const { id, controls } = this.cards()[this.at()] ?? {};
      if (id === undefined || id !== this.current() || !controls || this.asked.has(id)) return;
      this.asked.add(id);
      afterNextRender(() => void this.load(id, controls), { injector: this.injector });
    });
    afterNextRender(() => this.listen());
  }

  /** The card has, or is about to have, its own controls: its neighbours already see it in that shape. */
  protected controlled(card: HomeCard): boolean {
    return card.controls !== null && this.loaded().get(card.id) !== null;
  }

  private async load(id: string, controls: HomeCardControls): Promise<void> {
    const type = await controls().catch(() => null);
    const inputs = type && reflectComponentType(type)?.inputs;
    const follows = inputs?.some(({ templateName }) => templateName === 'current') ?? false;
    this.loaded.update((known) => new Map(known).set(id, type && { type, follows }));
  }

  protected lightEnded(event: AnimationEvent): void {
    if (event.animationName === 'ring-sweep-out') this.lit.set(null);
  }

  /** The cards go from where they are drawn now to their place in the next drawing. */
  private slide(): void {
    const track = this.track().nativeElement;
    const from = drawnAt(track);
    afterNextRender(
      () => {
        this.rest();
        if (this.motion.reduced()) return;
        const way = (from - drawnAt(track)) / this.stride();
        slideFrom(track, from, 'slow');
        this.parts().forEach(({ slot, icon }, index) => {
          const stops = stopsOf(index, this.at() - way, this.at());
          if (!stops.length) return;
          const frames = (of: (pose: DeckPose) => Keyframe) =>
            stops.map(({ offset, pose }) => ({ offset, ...of(pose) }));
          slideThrough(slot, frames(poseOfCard), 'slow');
          if (icon) slideThrough(icon, frames(poseOfIcon), 'slow');
        });
      },
      { injector: this.injector },
    );
  }

  private parts(): { slot: HTMLElement; icon: HTMLElement | null }[] {
    return Array.from(this.track().nativeElement.children, (slot) => ({
      slot: slot as HTMLElement,
      icon: slot.querySelector<HTMLElement>('.ico'),
    }));
  }

  /** From one card to the next, in px; never zero. */
  private stride(): number {
    return (this.track().nativeElement.firstElementChild as HTMLElement | null)?.offsetWidth || 1;
  }

  /** The deck stands this far from its place, in px, and each card is drawn by where that leaves it. */
  private stand(offset: number, stride: number): void {
    const track = this.track().nativeElement;
    track.style.translate = `${offset}px 0`;
    if (this.motion.reduced()) return;
    track.classList.add('held');
    const at = this.at() - offset / stride;
    this.parts().forEach(({ slot, icon }, index) => {
      const pose = poseAt(index - at);
      Object.assign(slot.style, poseOfCard(pose));
      if (icon) Object.assign(icon.style, poseOfIcon(pose));
    });
  }

  /** Nothing of a finger or of a slide is left: each card is drawn as the style sheet says. */
  private rest(): void {
    const track = this.track().nativeElement;
    track.classList.remove('held');
    track.style.translate = '';
    stopSlide(track);
    for (const { slot, icon } of this.parts()) {
      stopSlide(slot);
      Object.assign(slot.style, { scale: '', opacity: '' });
      if (!icon) continue;
      stopSlide(icon);
      Object.assign(icon.style, { translate: '', rotate: '' });
    }
  }

  private listen(): void {
    const track = this.track().nativeElement;
    const stop = new AbortController();
    const on = <K extends keyof HTMLElementEventMap>(
      type: K,
      run: (event: HTMLElementEventMap[K]) => void,
      capture = false,
    ) => track.addEventListener(type, run, { signal: stop.signal, capture });
    on('pointerdown', (event) => this.press(event));
    on('pointermove', (event) => this.follow(event));
    on('pointerup', (event) => this.release(event, true));
    on('pointercancel', (event) => this.release(event, false));
    // A finger starts captured by what it touched; only the loss of our own capture ends the swipe.
    on('lostpointercapture', (event) => {
      if (event.target === track) this.release(event, false);
    });
    on('dragstart', (event) => event.preventDefault());
    on('click', (event) => this.click(event), true);
    this.injector.get(DestroyRef).onDestroy(() => {
      stop.abort();
      this.rest();
    });
  }

  private press(event: PointerEvent): void {
    this.swiped = false;
    if ((event.target as Element).closest(OWN_GESTURES)) return;
    if (this.swipe || event.button !== 0 || this.cards().length < 2) return;
    const track = this.track().nativeElement;
    const drawn = drawnAt(track);
    this.rest();
    const offset = drawn - drawnAt(track);
    const stride = this.stride();
    if (offset) this.stand(offset, stride);
    this.swipe = {
      pointer: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      offset,
      stride,
      moved: false,
      last: { x: event.clientX, at: event.timeStamp, speed: 0 },
    };
  }

  private follow(event: PointerEvent): void {
    const swipe = this.swipe;
    if (swipe?.pointer !== event.pointerId) return;
    const way = event.clientX - swipe.x;
    if (!swipe.moved) {
      const rise = Math.abs(event.clientY - swipe.y);
      if (Math.max(Math.abs(way), rise) < SLOP) return;
      // Up or down: the gesture is of the page.
      if (rise > Math.abs(way)) return this.settle();
      swipe.moved = true;
      this.track().nativeElement.setPointerCapture?.(event.pointerId);
    }
    const spent = event.timeStamp - swipe.last.at;
    swipe.last = {
      x: event.clientX,
      at: event.timeStamp,
      speed: spent > 0 ? (event.clientX - swipe.last.x) / spent : swipe.last.speed,
    };
    const free = way < 0 ? this.next() : this.previous();
    this.stand(swipe.offset + (free ? way : way * PULL), swipe.stride);
  }

  private release(event: PointerEvent, counts: boolean): void {
    const swipe = this.swipe;
    if (swipe?.pointer !== event.pointerId) return;
    if (!swipe.moved || !counts) {
      this.swiped = swipe.moved;
      return this.settle();
    }
    this.swiped = true;
    const way = event.clientX - swipe.x;
    const wide = this.track().nativeElement.clientWidth;
    // A finger that stopped before it left is not flinging.
    const speed = event.timeStamp - swipe.last.at > 80 ? 0 : swipe.last.speed;
    const enough = Math.abs(way) > Math.max(SLOP * 3, wide * SWIPE_PART);
    const flung = Math.abs(speed) > FLING && Math.sign(speed) === Math.sign(way);
    const card = enough || flung ? (way < 0 ? this.next() : this.previous()) : null;
    if (!card) return this.settle();
    this.swipe = null;
    this.chosen.emit(card.id);
  }

  /** The finger is gone and the card stays: back to its place. */
  private settle(): void {
    this.swipe = null;
    if (this.track().nativeElement.style.translate) this.slide();
  }

  private click(event: MouseEvent): void {
    // A key press is a click without a pointer.
    if (this.swiped && event.detail !== 0) {
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    const id = (event.target as Element).closest<HTMLElement>('[data-card]')?.dataset['card'];
    if (id && id !== this.current()) this.chosen.emit(id);
  }
}
