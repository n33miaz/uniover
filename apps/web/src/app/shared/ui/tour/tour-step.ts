import { InjectionToken } from '@angular/core';

/** The gesture drawn beside a step. */
export type TourArt = 'tap' | 'swipe' | 'drag' | 'press';

/** One step: text only, never markup. A step whose `anchor` is not on the screen is left out. */
export interface TourStep {
  readonly id: string;
  /** Selector of the control the step points at; without it the card shows in the middle of the screen. */
  readonly anchor?: string;
  readonly title: string;
  readonly text: string;
  readonly art?: TourArt;
}

export interface Tour {
  readonly id: string;
  /** Selector that exists only while the screen of the tour is ready to be explained. */
  readonly ready: string;
  readonly steps: readonly TourStep[];
  /** `false`: this tour opens only when the person asks for it. */
  readonly autoOpen?: boolean;
}

/** The tour of each area, by the first segment of its address; loaded only when the person gets there. */
export type TourLoaders = Readonly<Record<string, () => Promise<Tour>>>;

export interface TourConfig {
  /** `false` turns every tour off, the ones asked for included. */
  readonly enabled: boolean;
  /** `false`: no tour opens by itself. */
  readonly autoOpen: boolean;
  readonly maxSteps: number;
  /** Time between the arrival at the screen and the tour, and between two tries while something else is on. */
  readonly delayMs: number;
}

export const DEFAULT_TOUR_CONFIG: TourConfig = {
  enabled: true,
  autoOpen: true,
  maxSteps: 5,
  delayMs: 600,
};

export const TOUR_CONFIG = new InjectionToken<TourConfig>('TOUR_CONFIG', {
  providedIn: 'root',
  factory: () => DEFAULT_TOUR_CONFIG,
});
