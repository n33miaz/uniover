import { InjectionToken, Type, inject } from '@angular/core';

/** Brings the component with the controls of a module; its code is not in the home until somebody needs it. */
export type HomeCardControls = () => Promise<Type<unknown>>;

/**
 * The controls that live in another module, by its id. A module does not import from another, so `app.config.ts` gives them
 * here, one line for each: `tv: () => import('./modules/tv/...').then((m) => m.TvHomeCard)`.
 */
export const GIVEN_CARD_CONTROLS = new InjectionToken<Partial<Record<string, HomeCardControls>>>(
  'GIVEN_CARD_CONTROLS',
  { providedIn: 'root', factory: () => ({}) },
);

/**
 * The controls of each module inside its card, by its id, one line for each. They load when the card becomes the current
 * one, after the home is drawn, and stay drawn when it leaves: a component here asks the server for nothing by itself, or
 * declares an input `current`, which tells whether its card is the one in front, and asks only while it is.
 * What does not load leaves the card as one without controls.
 */
export const HOME_CARD_CONTROLS = new InjectionToken<Partial<Record<string, HomeCardControls>>>(
  'HOME_CARD_CONTROLS',
  {
    providedIn: 'root',
    factory: () => ({
      pc: () => import('./home-pc-controls').then((m) => m.HomePcControls),
      ...inject(GIVEN_CARD_CONTROLS),
    }),
  },
);
