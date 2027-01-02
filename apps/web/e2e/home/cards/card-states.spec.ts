import { expect, expectNoHorizontalScroll, screenshot, test } from '../../fixtures';
import { expectNoA11yViolations, settle, smallTargets } from '../../screens/screen-helpers';
import { bringModule } from '../open-module';
import { STATES, openState } from './cards-kit';

// The routes of Playwright mock the API and do not see what goes through the service worker.
test.use({ serviceWorkers: 'block' });

const SIZES = [
  { width: 360, height: 640 },
  { width: 390, height: 790 },
  { width: 412, height: 915 },
  { width: 844, height: 390 },
  { width: 1280, height: 800 },
] as const;
/** Where the pictures go, when somebody wants them. */
const SHOTS = process.env['CARD_SHOTS'];

/** What is cut, over something else or out of the screen in the card that is in front. */
const misplaced = () => {
  const found: string[] = [];
  const card = document.querySelector('article.card.current')!;
  const slot = card.querySelector('.controls')!;
  const box = (node: Element) => node.getBoundingClientRect();
  const [room, whole] = [box(slot), box(card)];
  const drawn = (node: Element) => box(node).width > 1 && box(node).height > 1;
  for (const node of slot.querySelectorAll('p, button, input, .degrees, .key span')) {
    if (!drawn(node) || getComputedStyle(node).clipPath !== 'none') continue;
    const { top, bottom, left, right } = box(node);
    const out = top < room.top - 1 || bottom > room.bottom + 1;
    if (out || left < room.left - 1 || right > room.right + 1)
      found.push(`${node.className || node.tagName} leaves its room`);
  }
  const link = box(card.querySelector('.card-link')!);
  if (room.bottom > whole.bottom || link.bottom > whole.bottom) found.push('the card is too small');
  const crosses = (a: DOMRect, b: DOMRect) =>
    a.left < b.right && b.left < a.right && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;
  for (const name of ['.ico', 'h3', '.card-link'])
    if (crosses(room, box(card.querySelector(name)!))) found.push(`the room is over ${name}`);
  for (const name of ['article.card.current .card-link', 'app-home-module-bar'])
    if (box(document.querySelector(name)!).bottom > innerHeight) found.push(`${name} is below`);
  return found;
};

/** The header is the one of the card of the TV: the icon over the name in a tall card, and beside it in a short one. */
const header = (module: string) => {
  const card = document.querySelector(`article.card[data-module="${module}"]`)!;
  const box = (selector: string) => card.querySelector(selector)!.getBoundingClientRect();
  const [whole, icon, name] = [card.getBoundingClientRect(), box('.ico'), box('h3')];
  return {
    icon: [icon.width, icon.left - whole.left, icon.top - whole.top].map(Math.round),
    beside: name.left >= icon.right,
    under: name.top >= icon.bottom,
    middle: Math.abs(name.top + name.height / 2 - (icon.top + icon.height / 2)) <= 1,
  };
};

for (const state of STATES) {
  test(`${state.module}, ${state.name}: fits every screen, in light and dark`, async ({
    context,
    page,
  }) => {
    await page.emulateMedia({ colorScheme: 'light' });
    await page.setViewportSize(SIZES[1]);
    const { slot } = await openState(context, page, state);
    for (const size of SIZES) {
      await page.setViewportSize(size);
      await settle(page);
      const where = `${size.width} x ${size.height}`;
      await expect(slot, where).toBeVisible();
      expect.soft(await page.evaluate(misplaced), where).toEqual([]);
      expect.soft(await smallTargets(page), where).toEqual([]);
      await expectNoHorizontalScroll(page);
    }
    await page.setViewportSize(SIZES[1]);
    await settle(page);
    await expect(slot).toContainText(state.says);
    const sameHeader = async (shape: object) => {
      const ofTheTv = await page.evaluate(header, 'tv');
      expect(ofTheTv).toMatchObject(shape);
      // A neighbour is drawn smaller: only what the card in front measures can be compared.
      await bringModule(page, 'tv');
      await settle(page);
      const shown = await page.evaluate(header, 'tv');
      await bringModule(page, state.module);
      await settle(page);
      expect(await page.evaluate(header, state.module)).toEqual(shown);
    };
    await sameHeader({ beside: false, under: true });
    await page.setViewportSize(SIZES[0]);
    await settle(page);
    await sameHeader({ beside: true, middle: true });
    await page.setViewportSize(SIZES[1]);
    await settle(page);

    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme });
      for (const size of SHOTS ? [SIZES[1], SIZES[4]] : [SIZES[1]]) {
        await page.setViewportSize(size);
        await settle(page);
        if (SHOTS)
          await screenshot(
            page,
            `${SHOTS}/${state.module}-${state.name}-${size.width}x${size.height}-${colorScheme}.png`,
          );
      }
      await page.setViewportSize(SIZES[1]);
      await settle(page);
      await expectNoA11yViolations(page);
    }
  });
}
