import type { Locator, Page } from '@playwright/test';
import { GUEST } from '../auth/identity-mock';
import {
  DAUGHTER,
  type FamilyMock,
  HOLDER,
  LINK,
  VISIT,
  everyTv,
  oneTv,
  person,
  theAir,
  theList,
} from './family-mock';

export const LONG_NAME = 'Maria Aparecida dos Santos Albuquerque C';
export const PAUSED = '00000000-0000-4000-8000-000000000104';
export const OTHER_LINK = '00000000-0000-4000-8000-000000000182';
const ME = '00000000-0000-4000-8000-000000000081';
const HOUR = 3_600_000;

/** A noon that stands still: the words of an end change with the hour of the day. */
export const NOON = new Date(2026, 9, 20, 12);

/** A family with one of each: who has everything, who is paused, who has an end, links that wait, who came before, another family. */
export function fillFamily(family: FamilyMock) {
  const at = (hours: number) => new Date(NOON.getTime() + hours * HOUR).toISOString();
  family.own = {
    name: 'Família de Ana',
    shares: [everyTv, theAir, theList],
    members: [
      person(DAUGHTER, 'Filha'),
      person(PAUSED, 'Sobrinho', { paused: true }),
      person(VISIT, 'Visita', { kind: 'guest', until: at(24), length: 'day', shares: [oneTv] }),
    ],
  };
  family.links = [
    { id: LINK, createdAt: at(-1), expiresAt: at(47), kind: 'guest', length: 'weekend' },
    { id: OTHER_LINK, createdAt: at(-2), expiresAt: at(30), kind: 'family', length: null },
  ];
  family.before.tv = { [HOLDER]: 'Vizinho' };
  const other = (id: string, name: string, more: object = {}) => ({
    id: `00000000-0000-4000-8000-0000000001${id}`,
    name,
    role: 'member',
    shares: null,
    members: [
      person(HOLDER, 'Irmão', { isOwner: true, kind: null, paused: null, shares: null }),
      person(ME, GUEST.displayName, { shares: null, ...more }),
    ],
  });
  family.others = [
    other('91', 'Família do Irmão', { kind: 'guest', until: at(72), length: 'week' }),
    other('92', 'Família da Avó'),
  ];
}

/** Every control of the page that a person can use, as it is announced. The ones of the shell and of closed dialogs stay out. */
export async function controls(page: Page): Promise<string[]> {
  const tree = await page.locator('app-family-page, app-family-person-page').ariaSnapshot();
  const roles = /^\s*- (?:')?(link|button|switch|radio|combobox|textbox) "([^"]*)"/;
  return tree
    .split('\n')
    .map((line) => roles.exec(line))
    .filter((found) => found !== null)
    .map(([, role, name]) => `${role} ${name}`);
}

/**
 * Starts to write down every movement of the page: the name of the animation, or what a transition changes. The events of a
 * movement only come with a painted frame, and a browser that paints slowly can take the element away before one: each change
 * of the page is also asked which movements it started.
 */
export async function recordMotion(page: Page) {
  await page.evaluate(() => {
    const seen: string[] = [];
    Object.assign(window, { seenMotion: seen });
    const write = (target: EventTarget | null | undefined, name: string) =>
      target instanceof Element &&
      target.closest('app-family-page, app-family-person-page') &&
      seen.push(name.replace(/^.*_/, ''));
    addEventListener('animationstart', (e) => write(e.target, e.animationName), true);
    addEventListener('transitionrun', (e) => write(e.target, e.propertyName), true);
    new MutationObserver(() => {
      for (const move of document.getAnimations()) {
        const target = (move.effect as KeyframeEffect | null)?.target;
        if (move instanceof CSSAnimation) write(target, move.animationName);
        if (move instanceof CSSTransition) write(target, move.transitionProperty);
      }
    }).observe(document, { subtree: true, childList: true, attributeFilter: ['class'] });
  });
}

export const motionSeen = (page: Page) =>
  page.evaluate(() => (window as unknown as { seenMotion: string[] }).seenMotion.splice(0));

/**
 * The heights of `selector` from a tap on `control` until it has nothing left to move. The movement is put at each 10 ms of its
 * own time, so every height of it is read however slowly the browser paints. With `stopAt` it is left still at that moment.
 */
export const heightsAfterTap = (control: Locator, selector: string, stopAt?: number) =>
  control.evaluate(
    async (tapped: HTMLElement, { selector, stopAt }) => {
      const part = () => document.querySelector<HTMLElement>(selector);
      const opens = !part();
      const heights: number[] = [];
      const read = () => {
        const height = part()?.getBoundingClientRect().height;
        if (height !== undefined) heights.push(Math.round(height * 10) / 10);
      };
      const start = performance.now();
      tapped.click();
      // Longer than the longest wait of a group plus the movement itself.
      while (performance.now() - start < 700 && (opens || part())) {
        await new Promise(requestAnimationFrame);
        const moves = (part()?.getAnimations() ?? []).filter((m) => m.playState === 'running');
        if (moves.length === 0) {
          read();
          continue;
        }
        const end = Math.max(...moves.map((m) => Number(m.effect!.getComputedTiming().endTime)));
        for (const move of moves) move.pause();
        for (let at = 0; at <= (stopAt ?? end); at += 10) {
          for (const move of moves) move.currentTime = at;
          read();
        }
        if (stopAt !== undefined) break;
        for (const move of moves) move.finish();
      }
      return heights;
    },
    { selector, stopAt },
  );

/** The heights of the bar of Salvar, from a tap on the switch `name`. */
export const barHeights = (page: Page, name: string) =>
  heightsAfterTap(page.getByRole('switch', { name }), '.save');

/** What is drawn of the rows, group by group: where each one starts and how tall it is. */
export const groupBoxes = (page: Page) =>
  page.locator('main .ui-group').evaluateAll((groups) =>
    groups.map((element) => {
      const { top, height } = element.getBoundingClientRect();
      return { top: top + scrollY, height };
    }),
  );
