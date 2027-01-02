import { InjectionToken, Type } from '@angular/core';

/**
 * The place for the controls of a module inside its card (volume, power, temperature, lock): one component for each
 * module, by its id. None has one yet, so the card draws nothing there.
 */
export const HOME_CARD_CONTROLS = new InjectionToken<Partial<Record<string, Type<unknown>>>>(
  'HOME_CARD_CONTROLS',
  { providedIn: 'root', factory: () => ({}) },
);
