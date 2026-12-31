import { TestBed } from '@angular/core/testing';
import { PairLinkSheet } from '../../ui/pair-sheet-link';
import { PairSameSheet } from '../../ui/pair-sheet-same';
import { TvPrefs } from '../tv-prefs';
import { TvSelection } from '../tv-selection';
import { makeTv } from '../../tv-test-kit';
import { TV_LINK_QUESTION, TV_SAME_QUESTION } from './tv-link-question';

describe('TV link questions with a fake dialog', () => {
  const opened = async (tag: string) => {
    await vi.waitFor(() => expect(document.querySelector(`${tag} dialog[open]`)).toBeTruthy());
    return document.querySelector(`${tag} dialog`)!;
  };
  const dismiss = (dialog: Element) =>
    dialog.dispatchEvent(new Event('cancel', { cancelable: true }));
  const watch = (answer: Promise<unknown>) => {
    const settled = vi.fn();
    void answer.then(settled);
    return settled;
  };
  const nextTask = () => new Promise((resolve) => setTimeout(resolve));

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        { provide: TvPrefs, useValue: { nameOf: () => '' } },
        { provide: TvSelection, useValue: { tvs: () => null } },
      ],
    });
    TestBed.overrideComponent(PairLinkSheet, {
      set: {
        template: `<dialog #dialog (cancel)="choose(null, $event)">
          @for (tv of tvs(); track tv.id) {
            <button type="button" (click)="choose(tv.id)">{{ tv.id }}</button>
          }
        </dialog>`,
      },
    });
    TestBed.overrideComponent(PairSameSheet, {
      set: { template: '<dialog #dialog (cancel)="choose(null, $event)"></dialog>' },
    });
  });

  it.each([
    {
      question: 'link',
      tag: 'app-tv-pair-link-sheet',
      ask: () => TestBed.inject(TV_LINK_QUESTION)([makeTv('casa')]),
    },
    {
      question: 'same TV',
      tag: 'app-tv-pair-same-sheet',
      ask: () => TestBed.inject(TV_SAME_QUESTION)(makeTv('casa')),
    },
  ])(
    'keeps the $question question pending until dismissed, then removes it',
    async ({ tag, ask }) => {
      const answer = ask();
      const settled = watch(answer);
      const dialog = await opened(tag);

      await nextTask();
      expect(settled).not.toHaveBeenCalled();
      expect(dialog.isConnected).toBe(true);

      dismiss(dialog);
      expect(await answer).toBeNull();
      expect(document.querySelector(tag)).toBeNull();
    },
  );

  it('returns the TV selected when the question is asked again after a dismissal', async () => {
    const ask = TestBed.inject(TV_LINK_QUESTION);
    const tvs = [makeTv('casa'), makeTv('quarto')];

    const first = ask(tvs);
    dismiss(await opened('app-tv-pair-link-sheet'));
    expect(await first).toBeNull();

    const second = ask(tvs);
    const dialog = await opened('app-tv-pair-link-sheet');
    expect(document.querySelectorAll('app-tv-pair-link-sheet')).toHaveLength(1);
    dialog.querySelectorAll('button')[1].click();

    expect(await second).toBe('quarto');
    expect(document.querySelector('app-tv-pair-link-sheet')).toBeNull();
  });
});
