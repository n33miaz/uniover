import type { Page } from '@playwright/test';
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

/** Starts to write down every movement of the page: the name of the animation, or what a transition changes. */
export async function recordMotion(page: Page) {
  await page.evaluate(() => {
    const seen: string[] = [];
    Object.assign(window, { seenMotion: seen });
    const inFamily = (event: Event) =>
      event.target instanceof Element &&
      event.target.closest('app-family-page, app-family-person-page');
    addEventListener(
      'animationstart',
      (e) => inFamily(e) && seen.push(e.animationName.replace(/^.*_/, '')),
      true,
    );
    addEventListener('transitionrun', (e) => inFamily(e) && seen.push(e.propertyName), true);
  });
}

export const motionSeen = (page: Page) =>
  page.evaluate(() => (window as unknown as { seenMotion: string[] }).seenMotion.splice(0));

/** The height of the bar of Salvar in each frame, from a tap on `name` until the bar has nothing left to move. */
export const barHeights = (page: Page, name: string) =>
  page.getByRole('switch', { name }).evaluate(async (field: HTMLElement) => {
    const bar = () => document.querySelector<HTMLElement>('.save');
    const opens = !bar();
    const heights: number[] = [];
    const start = performance.now();
    field.click();
    // Longer than the longest wait of a group plus the movement itself.
    while (performance.now() - start < 700 && (opens || bar())) {
      await new Promise(requestAnimationFrame);
      const height = bar()?.getBoundingClientRect().height;
      if (height !== undefined) heights.push(Math.round(height * 10) / 10);
    }
    return heights;
  });

/** What is drawn of the rows, group by group: where each one starts and how tall it is. */
export const groupBoxes = (page: Page) =>
  page.locator('main .ui-group').evaluateAll((groups) =>
    groups.map((element) => {
      const { top, height } = element.getBoundingClientRect();
      return { top: top + scrollY, height };
    }),
  );
