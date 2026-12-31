import { Page } from '@playwright/test';
import { IdentityMock, OWNER, mockIdentityApi } from '../auth/identity-mock';
import { expect, expectNoHorizontalScroll, screenshot, test } from '../fixtures';
import { expectNoA11yViolations, settle, smallTargets } from '../screens/screen-helpers';
import { installFakeEventSource, mockTvApi } from '../tv/tv-mock';
import { mockHomeDevices } from './home-devices';

// The routes of Playwright mock the API and do not see what goes through the service worker.
test.use({ serviceWorkers: 'block' });

const SIZES = [
  { width: 360, height: 740 },
  { width: 412, height: 915 },
  { width: 1280, height: 800 },
] as const;

let identity: IdentityMock;

test.beforeEach(async ({ context, page }) => {
  identity = await mockIdentityApi(context);
  identity.loggedIn = true;
  await mockHomeDevices(context, identity, await mockTvApi(context, identity));
  await installFakeEventSource(page);
});

const firstName = OWNER.displayName.split(' ')[0];
const greeting = (page: Page) => page.getByRole('heading', { level: 1 });
const mark = (page: Page) => page.locator('.agent-status');
const band = (page: Page) => page.locator('app-session-notice .notice');

async function openHome(page: Page) {
  await page.goto('/');
  await expect(greeting(page)).toContainText(firstName);
  await expect(mark(page)).toHaveAttribute('aria-label', '1 TV conectada');
  await settle(page);
}

test('with no answer from the server the home keeps the name and the mark, and the band leaves by itself', async ({
  page,
}) => {
  await openHome(page);
  const place = await mark(page).boundingBox();

  identity.offline = true;
  await page.clock.install();
  await page.reload();
  await expect(greeting(page)).toContainText(firstName);
  await expect(mark(page)).toHaveAttribute(
    'aria-label',
    'Estado dos computadores e TVs ainda não conhecido',
  );
  await expect(async () => {
    await page.clock.fastForward(10_000);
    await expect(band(page)).toHaveText('Sem resposta do servidor. O app tenta de novo sozinho.', {
      timeout: 500,
    });
  }).toPass();
  await expect(greeting(page)).toContainText(firstName);

  // Some minutes later the server is back: nobody touches the screen.
  await page.clock.fastForward(240_000);
  identity.offline = false;
  await page.clock.runFor(15_000);
  await expect(band(page)).toHaveCount(0);
  await expect(mark(page)).toHaveAttribute('aria-label', '1 TV conectada');
  await expect(greeting(page)).toContainText(firstName);
  expect(await mark(page).boundingBox()).toEqual(place);
});

for (const size of SIZES) {
  for (const colorScheme of ['light', 'dark'] as const) {
    test(`the modules row and the edit sheet at ${size.width} px, ${colorScheme}`, async ({
      page,
    }, info) => {
      await page.setViewportSize(size);
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
      await openHome(page);
      const print = (name: string) =>
        screenshot(
          page,
          `test-results/home-edit/${name}-${size.width}-${colorScheme}-${info.project.name}.png`,
        );
      await print('home');

      const box = async (selector: string) => (await page.locator(selector).boundingBox())!;
      const title = await box('#modules-label');
      const edit = await box('.section-head .edit');
      const grid = await box('.grid');
      expect(edit.height).toBeGreaterThanOrEqual(44);
      expect(edit.width).toBeGreaterThanOrEqual(44);
      // One line, on the same axis, from edge to edge of the cards.
      expect(Math.abs(title.y + title.height / 2 - (edit.y + edit.height / 2))).toBeLessThanOrEqual(
        1,
      );
      expect(Math.abs(title.x - grid.x)).toBeLessThanOrEqual(1);
      expect(Math.abs(edit.x + edit.width - (grid.x + grid.width))).toBeLessThanOrEqual(1);

      await page.getByRole('button', { name: 'Editar', exact: true }).click();
      const sheet = page.getByRole('dialog', { name: 'Personalizar' });
      await expect(sheet).toBeVisible();
      await settle(page);
      await print('sheet');
      const cut = await sheet
        .locator('.name')
        .evaluateAll((names) =>
          names
            .filter(
              (name) =>
                name.scrollWidth > name.clientWidth ||
                name.getBoundingClientRect().height >
                  parseFloat(getComputedStyle(name).lineHeight) * 1.5,
            )
            .map((name) => name.textContent),
        );
      expect(cut).toEqual([]);
      // Whole on the screen and in the sheet, which cuts what passes its edges; half a pixel is rounding.
      const done = (await sheet.getByRole('button', { name: 'Concluir' }).boundingBox())!;
      for (const frame of [{ x: 0, y: 0, ...size }, (await sheet.boundingBox())!]) {
        expect(done.x).toBeGreaterThanOrEqual(frame.x - 0.5);
        expect(done.y).toBeGreaterThanOrEqual(frame.y - 0.5);
        expect(done.x + done.width).toBeLessThanOrEqual(frame.x + frame.width + 0.5);
        expect(done.y + done.height).toBeLessThanOrEqual(frame.y + frame.height + 0.5);
      }
      await expectNoHorizontalScroll(page);
      expect(await smallTargets(page)).toEqual([]);
      await expectNoA11yViolations(page);
    });
  }
}

// The system font changes with the device, so the room is checked in em and not with the font of the
// machine that runs the test: in DejaVu Sans Bold "Monitor dos Serviços" takes about 11.75 em.
test('the edit sheet at 360 px keeps room for the longest name in a wide system font', async ({
  page,
}) => {
  await page.setViewportSize(SIZES[0]);
  await openHome(page);
  await page.getByRole('button', { name: 'Editar', exact: true }).click();
  const rows = page.getByRole('dialog', { name: 'Personalizar' }).locator('.row .show');
  await expect(rows.first()).toBeVisible();
  await settle(page);
  const room = await rows.evaluateAll((labels) =>
    labels.map((label) => {
      const name = label.querySelector('.name')!;
      const free =
        label.querySelector('input')!.getBoundingClientRect().left -
        name.getBoundingClientRect().left -
        parseFloat(getComputedStyle(label).columnGap);
      return free / parseFloat(getComputedStyle(name).fontSize);
    }),
  );
  expect(Math.min(...room)).toBeGreaterThanOrEqual(11.75);
});

test('hiding by the name of the module changes the home behind the sheet, and restoring brings it back', async ({
  page,
}) => {
  await openHome(page);
  const tv = page.locator('article.card[data-module="tv"]');
  await page.getByRole('button', { name: 'Editar', exact: true }).click();
  const sheet = page.getByRole('dialog', { name: 'Personalizar' });
  const restore = sheet.getByRole('button', { name: 'Voltar ao Padrão' });
  await expect(restore).toBeDisabled();
  await sheet.locator('.row[data-id="tv"] .name').click();
  await expect(tv).toHaveCount(0);
  await expect(sheet).toBeVisible();
  await restore.click();
  await expect(tv).toHaveCount(1);
  await expect(sheet.getByRole('button', { name: 'Concluir' })).toBeFocused();
  await sheet.getByRole('button', { name: 'Concluir' }).click();
  await expect(sheet).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Editar', exact: true })).toBeFocused();
});
