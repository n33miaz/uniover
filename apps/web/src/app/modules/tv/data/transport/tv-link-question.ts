import { DOCUMENT } from '@angular/common';
import {
  ApplicationRef,
  EnvironmentInjector,
  InjectionToken,
  type OutputEmitterRef,
  type Type,
  createComponent,
  inject,
} from '@angular/core';
import type { TvSummary } from '../tv-types';

/** Asks which of these TVs of the account is the one just paired. `null`: none, it is another TV. */
export type TvLinkQuestion = (tvs: readonly TvSummary[]) => Promise<string | null>;

/** Asks if the TV of this phone is this one of the account. `null`: the person closed it with no answer. */
export type TvSameQuestion = (tv: TvSummary) => Promise<'same' | 'other' | null>;

/** Shows a sheet over whatever is on the screen and waits for its answer. */
function sheetOpener() {
  const app = inject(ApplicationRef);
  const environmentInjector = inject(EnvironmentInjector);
  const doc = inject(DOCUMENT);
  return <T>(
    tag: string,
    type: Type<{ readonly answered: OutputEmitterRef<T> }>,
    inputs: Readonly<Record<string, unknown>>,
  ): Promise<T> =>
    new Promise((resolve) => {
      const hostElement = doc.body.appendChild(doc.createElement(tag));
      const sheet = createComponent(type, { environmentInjector, hostElement });
      for (const [name, value] of Object.entries(inputs)) sheet.setInput(name, value);
      sheet.instance.answered.subscribe((answer) => {
        resolve(answer);
        sheet.destroy();
        hostElement.remove();
      });
      app.attachView(sheet.hostView);
    });
}

export const TV_LINK_QUESTION = new InjectionToken<TvLinkQuestion>('TV_LINK_QUESTION', {
  providedIn: 'root',
  factory: () => {
    const open = sheetOpener();
    return async (tvs) => {
      const { PairLinkSheet } = await import('../../ui/pair-sheet-link');
      return open('app-tv-pair-link-sheet', PairLinkSheet, { tvs });
    };
  },
});

export const TV_SAME_QUESTION = new InjectionToken<TvSameQuestion>('TV_SAME_QUESTION', {
  providedIn: 'root',
  factory: () => {
    const open = sheetOpener();
    return async (tv) => {
      const { PairSameSheet } = await import('../../ui/pair-sheet-same');
      return open('app-tv-pair-same-sheet', PairSameSheet, { tv });
    };
  },
});
