import { DOCUMENT } from '@angular/common';
import {
  ApplicationRef,
  EnvironmentInjector,
  InjectionToken,
  createComponent,
  inject,
} from '@angular/core';
import type { TvSummary } from '../tv-types';

/** Asks which of these TVs of the account is the one just paired. `null`: none, it is another TV. */
export type TvLinkQuestion = (tvs: readonly TvSummary[]) => Promise<string | null>;

export const TV_LINK_QUESTION = new InjectionToken<TvLinkQuestion>('TV_LINK_QUESTION', {
  providedIn: 'root',
  factory: () => {
    const app = inject(ApplicationRef);
    const environmentInjector = inject(EnvironmentInjector);
    const doc = inject(DOCUMENT);
    return async (tvs) => {
      const { PairLinkSheet } = await import('../../ui/pair-sheet-link');
      return new Promise((resolve) => {
        const hostElement = doc.body.appendChild(doc.createElement('app-tv-pair-link-sheet'));
        const sheet = createComponent(PairLinkSheet, { environmentInjector, hostElement });
        sheet.setInput('tvs', tvs);
        sheet.instance.answered.subscribe((tvId) => {
          resolve(tvId);
          sheet.destroy();
          hostElement.remove();
        });
        app.attachView(sheet.hostView);
      });
    };
  },
});
