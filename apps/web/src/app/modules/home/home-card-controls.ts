import { DOCUMENT, NgComponentOutlet } from '@angular/common';
import {
  Component,
  ElementRef,
  InjectionToken,
  Type,
  afterNextRender,
  computed,
  effect,
  inject,
  signal,
} from '@angular/core';
import { HomeDeck } from './home-deck';

/**
 * What each module puts in its card, in a file of its own that comes after the home is drawn. This map is the only place where
 * the home names other modules, and only by a lazy `import()`: no code of theirs is in the file of the home.
 */
/* eslint-disable boundaries/dependencies */
const CARDS: Readonly<Record<string, () => Promise<Type<unknown>>>> = {
  training: () =>
    import('../training/home-card/training-home-card').then((m) => m.TrainingHomeCard),
  shopping: () =>
    import('../shopping/home-card/shopping-home-card').then((m) => m.ShoppingHomeCard),
  climate: () => import('../climate/home-card/climate-home-card').then((m) => m.ClimateHomeCard),
  vacuum: () => import('../vacuum/home-card/vacuum-home-card').then((m) => m.VacuumHomeCard),
};
/* eslint-enable boundaries/dependencies */

/** A phone on its side: the card is one line of icon, name and button (`home-deck.css`), with no place for anything else. */
const NO_ROOM = '(max-height: 480px) and (orientation: landscape)';

/** The card slides away in less than this, still with what it showed. */
const LEAVES_MS = 400;

/**
 * The room of a module in its card. It has its height from the first drawing, so nothing moves when the content comes. The
 * content exists only while the card is the current one: the others read nothing and ask nothing. It measures its room with
 * the container `home-card`, and draws itself for it.
 */
@Component({
  selector: 'app-home-card-slot',
  imports: [NgComponentOutlet],
  template: `
    @if (content(); as content) {
      <ng-container *ngComponentOutlet="content" />
    }
  `,
  styles: `
    /*
     * All the room the card gives. A card that gives none of its own (the height of its place is the one of what is in it) has
     * what is free between the state and the button on a phone of 790 px, so the icon and the name stay where they are in the
     * other cards.
     */
    :host {
      display: block;
      height: 100%;
      min-height: 112px;
      margin-block: -8px 8px;
      container: home-card / size;
    }

    /* A short window has one line. */
    @media (max-height: 620px) {
      :host {
        min-height: 62px;
      }
    }

    /* Below this there is no line left. A field in use stays: the keyboard of the phone is what took the height. */
    @media (max-height: 559px) {
      :host(:not(:focus-within)) {
        display: none;
      }
    }
  `,
})
export class HomeCardSlot {
  private readonly deck = inject(HomeDeck);
  private readonly id = signal<string | null>(null);
  private readonly shown = computed(() => {
    const id = this.id();
    return id === this.deck.current() &&
      this.deck.cards().some((card) => card.id === id && card.path)
      ? id
      : null;
  });
  protected readonly content = signal<Type<unknown> | null>(null);

  constructor() {
    const host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
    afterNextRender(() =>
      this.id.set(host.closest<HTMLElement>('[data-card]')?.dataset['card'] ?? null),
    );
    effect((onCleanup) => {
      const load = CARDS[this.shown() ?? ''];
      if (!load) {
        const leave = setTimeout(() => this.content.set(null), LEAVES_MS);
        onCleanup(() => clearTimeout(leave));
        return;
      }
      let waits = true;
      onCleanup(() => (waits = false));
      // Without the file (no network) the room stays empty; the next visit asks again.
      load().then(
        (type) => waits && this.content.set(type),
        () => undefined,
      );
    });
  }
}

/**
 * The controls of a module inside its card (volume, power, temperature, lock): one component for each module, by its id. Where
 * the card has no room for them the module has none.
 */
export const HOME_CARD_CONTROLS = new InjectionToken<Partial<Record<string, Type<unknown>>>>(
  'HOME_CARD_CONTROLS',
  {
    providedIn: 'root',
    factory: () => {
      const doc = inject(DOCUMENT);
      const narrow = doc.defaultView?.matchMedia?.(NO_ROOM);
      const room = signal(!narrow?.matches);
      narrow?.addEventListener('change', () => {
        // The keyboard of a small phone makes this change too, and the field in use must not go away with it.
        if (narrow.matches && doc.activeElement?.closest('app-home-card-slot')) return;
        room.set(!narrow.matches);
      });
      const place = { enumerable: true, get: () => (room() ? HomeCardSlot : undefined) };
      return Object.defineProperties(
        {},
        Object.fromEntries(Object.keys(CARDS).map((id) => [id, place])),
      );
    },
  },
);
