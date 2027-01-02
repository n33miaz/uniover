import { Locator, Page } from '@playwright/test';
import { asGuest, bootStack, hold, open, Stack } from '../catalog/catalog-setup';
import { SALA_ID, seedSettings } from '../catalog/catalog-seed';
import { expect, expectNoHorizontalScroll, test } from '../fixtures';
import { fitsOneRow, settle, smallTargets } from '../screens/screen-helpers';
import { sampleColors, shoot } from '../tv/pixels';
import { mockPeopleApi } from './people-mock';

// Playwright does not intercept what goes through the service worker. The dates depend on the time zone and language.
test.use({
  serviceWorkers: 'block',
  timezoneId: 'America/Sao_Paulo',
  locale: 'pt-BR',
  // The narrowest phone of the reference range: what fits here fits on the others.
  viewport: { width: 360, height: 740 },
});

let stack: Stack;

test.beforeEach(async ({ context, page }) => {
  stack = await bootStack(context, page);
  seedSettings(stack);
  await page.emulateMedia({ reducedMotion: 'reduce' });
});

const top = async (locator: Locator) => (await locator.boundingBox())!.y;

/** How many lines the text of an element takes. */
const lines = (locator: Locator) =>
  locator.evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    return new Set(Array.from(range.getClientRects(), (rect) => Math.round(rect.top))).size;
  });

/** The words of the last line of an element. */
const lastLine = (locator: Locator) =>
  locator.evaluate((element) => {
    const text = element.firstChild as Text;
    const words = Array.from(text.data.matchAll(/\S+/g), (match) => {
      const range = document.createRange();
      range.setStart(text, match.index);
      range.setEnd(text, match.index + match[0].length);
      return { word: match[0], top: Math.round(range.getBoundingClientRect().top) };
    });
    return words.filter((word) => word.top === words.at(-1)!.top).map((word) => word.word);
  });

async function isBlue(page: Page, target: Locator): Promise<boolean> {
  const box = (await target.boundingBox())!;
  const points: [number, number][] = [];
  // The clear button of the browser sits at the right end of the field.
  for (let x = box.x + box.width - 44; x < box.x + box.width - 8; x += 0.5) {
    for (let y = box.y + 12; y < box.y + box.height - 12; y += 0.5) points.push([x, y]);
  }
  const colors = await sampleColors(page, await shoot(page, test.info()), points);
  return colors.some(([red, green, blue]) => blue! - Math.max(red!, green!) > 30);
}

test('a result of the search leaves no word alone on the last line', async ({ page }) => {
  await open(page, '/ajustes');
  await page.getByRole('searchbox').fill('tv');
  await expect(page.locator('.results .ui-row-sub').first()).toBeVisible();
  for (const about of await page.locator('.ui-row-sub').all()) {
    if ((await lines(about)) > 1) expect((await lastLine(about)).length).toBeGreaterThan(1);
  }
});

test('the button that clears the search is not the blue one of the browser', async ({ page }) => {
  await open(page, '/ajustes');
  const search = page.getByRole('searchbox');
  await search.fill('tv');
  expect(await isBlue(page, search)).toBe(false);
});

test('the activities keep date and time together and do not jump when the storage time arrives', async ({
  page,
}) => {
  const release = await hold(page, '**/api/v1/identity/audit**');
  await page.goto('/ajustes/auditoria');
  await page.locator('app-loading-skeleton').waitFor();
  const filters = page.getByRole('button', { name: 'Filtros' });
  const list = page.locator('app-loading-skeleton');
  const before = [await top(filters), await top(list)];
  release();
  await page.locator('.entry').first().waitFor();
  await settle(page);
  expect([await top(filters), await top(page.locator('.list'))]).toEqual(before);
  await expect(page.locator('.retention')).toContainText('Guardamos por 180 dias');
  // The time never goes down alone: the last line always has the date with it.
  for (const meta of await page.locator('.entry .ui-row-sub').all()) {
    const last = await meta.evaluate((element) => {
      const text = element.firstChild as Text;
      const range = document.createRange();
      const at = (index: number) => {
        range.setStart(text, index);
        range.setEnd(text, index + 1);
        return Math.round(range.getBoundingClientRect().top);
      };
      return at(text.data.search(/\d/)) === at(text.data.trimEnd().length - 1);
    });
    expect(last).toBe(true);
  }
});

test('the history of a TV does not jump when its name arrives', async ({ page }) => {
  const release = await hold(page, '**/api/v1/tv/**');
  await page.goto(`/ajustes/tv/${SALA_ID}/historico`);
  await page.locator('app-loading-skeleton').waitFor();
  const before = await top(page.locator('app-loading-skeleton'));
  release();
  await page.locator('.tv-name', { hasText: 'Sala' }).waitFor();
  await settle(page);
  expect(await top(page.locator('.history, .empty'))).toBeCloseTo(before, 0);
});

test('with nobody invited, the empty list opens the invite in one tap', async ({ page }) => {
  stack.identity.guests.length = 0;
  stack.identity.invites.length = 0;
  await open(page, '/ajustes/pessoas');
  await page.getByRole('link', { name: 'Convidar Alguém' }).click();
  await expect(page).toHaveURL(/\/familia\/convidar$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Convidar' })).toBeVisible();
});

test('a long name of a person stays on one line on the TVs of each one', async ({ page }) => {
  const longName = 'Bruno dos Santos Albuquerque Cavalcanti';
  stack.identity.guests[0]!.displayName = longName;
  await open(page, '/ajustes/tvs-por-pessoa');
  expect(await lines(page.locator('.name', { hasText: 'Bruno' }))).toBe(1);
  // The cut is only visual: the action of the line still says the whole name.
  await expect(page.getByRole('link', { name: `Mudar as TVs de ${longName}` })).toBeInViewport({
    ratio: 1,
  });
  await expectNoHorizontalScroll(page);
});

test('the periods of use fit on one line', async ({ context, page }) => {
  await mockPeopleApi(context, stack.identity);
  await open(page, `/ajustes/pessoas?pessoa=${stack.identity.guests[0]!.id}`);
  for (const period of await page.locator('.periods .ui-btn').all()) {
    expect(await lines(period)).toBe(1);
  }
});

test('the computers of a person line up their actions with the name', async ({ page }) => {
  asGuest(stack.identity, ['module:pc']);
  await open(page, '/ajustes/dispositivos');
  const card = page.locator('.item').first();
  const left = async (locator: Locator) => Math.round((await locator.boundingBox())!.x);
  const rename = card.getByRole('button', { name: /^Renomear/ });
  const revoke = card.getByRole('button', { name: /^Tirar o acesso/ });
  const name = await left(card.locator('.name').first());
  expect(await left(rename)).toBe(name);
  // The width of the letters is of the system font: side by side when both fit, each on a whole line when they do not.
  const actions = card.locator('.actions');
  if (await fitsOneRow(actions)) expect(await top(rename)).toBe(await top(revoke));
  else {
    expect(await left(revoke)).toBe(name);
    const row = (await actions.boundingBox())!.width;
    for (const action of [rename, revoke]) {
      expect((await action.boundingBox())!.width).toBeCloseTo(row, 0);
    }
  }
  expect(await smallTargets(page)).toEqual([]);

  await rename.click();
  const field = (await card.getByRole('textbox').boundingBox())!;
  const box = (await card.boundingBox())!;
  expect(field.width).toBeGreaterThan(box.width - 40);
  await expectNoHorizontalScroll(page);
});
