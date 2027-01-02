import { InjectionToken, Type } from '@angular/core';

/** Brings the component with the controls of a module; its code is not in the home until somebody needs it. */
export type HomeCardControls = () => Promise<Type<unknown>>;

/**
 * The controls of each module inside its card, by its id, one line for each. They load when the card becomes the current
 * one, after the home is drawn, and stay drawn when it leaves: a component here asks the server for nothing by itself.
 * What does not load leaves the card as one without controls.
 */
export const HOME_CARD_CONTROLS = new InjectionToken<Partial<Record<string, HomeCardControls>>>(
  'HOME_CARD_CONTROLS',
  {
    providedIn: 'root',
    factory: () => ({
      pc: () => import('./home-pc-controls').then((m) => m.HomePcControls),
    }),
  },
);
