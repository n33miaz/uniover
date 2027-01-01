import type { BrowserContext, Locator, Page } from '@playwright/test';
import { mockIdentityApi } from '../auth/identity-mock';
import { expect, expectNoHorizontalScroll, test } from '../fixtures';
import { afterFrames, expectNoA11yViolations } from '../screens/screen-helpers';
import { HOT_STATE, emitSse, installFakeEventSource, mockTvApi, waitForTvStream } from './tv-mock';

test.use({ serviceWorkers: 'block', reducedMotion: 'reduce' });

const NOT_PAIRED = { ...HOT_STATE, connection: 'not_paired' };
const chart = [
  { width: 390, height: 844, large: false },
  { width: 320, height: 568, large: false },
  { width: 320, height: 568, large: true },
  { width: 740, height: 360, large: false },
];

async function openTv(page: Page, context: BrowserContext) {
  const identity = await mockIdentityApi(context);
  identity.loggedIn = true;
  const tv = await mockTvApi(context, identity);
  tv.state = { ...NOT_PAIRED };
  await installFakeEventSource(page);
  await page.goto('/tv');
  await waitForTvStream(page, tv);
  await emitSse(page, 'tv.state', NOT_PAIRED);
  return tv;
}

const activatePairing = (page: Page) =>
  page.locator('.tv-notice.shown').getByRole('button', { name: 'Parear', exact: true }).click();

async function capture(page: Page, width: number, theme: string, phase: string) {
  const directory = process.env['TV_PAIR_SCREENSHOTS'];
  if (directory) {
    await page.screenshot({
      path: `${directory}/${width}-${theme}-${phase}.jpg`,
      type: 'jpeg',
      quality: 88,
    });
  }
}

async function measure(page: Page, dialog: Locator, title: string) {
  await expect(dialog.getByRole('heading', { name: title, exact: true })).toBeVisible();
  await afterFrames(page);
  await expectNoHorizontalScroll(page);
  const size = await dialog.evaluate((element) => ({
    height: element.getBoundingClientRect().height,
    contentHeight: element.scrollHeight,
    overflow: element.scrollWidth - element.clientWidth,
    motion: element.getAnimations({ subtree: true }).length,
    small: [...element.querySelectorAll('button, input')]
      .filter((target) => {
        const { width, height } = target.getBoundingClientRect();
        return width < 44 || height < 44;
      })
      .map((target) => target.textContent?.trim() || target.getAttribute('aria-label')),
  }));
  expect(size.overflow).toBe(0);
  expect(size.motion).toBe(0);
  expect(size.small).toEqual([]);
  return [size.height, size.contentHeight];
}

/** The boxes stand clear of the TV above them and of the small line under them. */
async function expectRoomAroundBoxes(dialog: Locator) {
  const room = await dialog.evaluate((element) => {
    const rect = (selector: string) => element.querySelector(selector)!.getBoundingClientRect();
    const boxes = rect('.boxes');
    return { above: boxes.top - rect('.time').bottom, below: rect('.tv-name').top - boxes.bottom };
  });
  expect(room.above).toBeGreaterThanOrEqual(8);
  expect(Math.round(room.below * 10) / 10).toBeGreaterThanOrEqual(16);
}

for (const { width, height, large } of chart) {
  for (const theme of ['light', 'dark'] as const) {
    test(`the pairing sheet keeps its height at ${width}px in ${theme}${large ? ' with large text' : ''}`, async ({
      page,
      context,
    }) => {
      test.skip(test.info().project.name !== 's23-fe', 'layout is covered on Chromium');
      await page.setViewportSize({ width, height });
      await page.emulateMedia({ colorScheme: theme });
      const tv = await openTv(page, context);
      if (large) {
        await page.evaluate(() => (document.documentElement.style.fontSize = '32px'));
      }

      let showCode!: () => void;
      const codeReady = new Promise<void>((resolve) => (showCode = resolve));
      await page.route('**/pair*', async (route) => {
        if (route.request().method() === 'POST' && !route.request().postDataJSON()?.code) {
          await codeReady;
        }
        await route.fallback();
      });
      const dialog = page.locator('app-tv-pair-sheet dialog');
      const checkPhase = async (phase: string, title: string) => {
        const size = await measure(page, dialog, title);
        if (['asking', 'entry', 'refused'].includes(phase)) await expectRoomAroundBoxes(dialog);
        if (!large) await capture(page, width, theme, phase);
        return size;
      };

      await activatePairing(page);
      const heightWhileAsking = await checkPhase('asking', 'Código na TV');
      await expectNoA11yViolations(page);
      showCode();
      expect(await checkPhase('entry', 'Digite o Código')).toEqual(heightWhileAsking);
      tv.pairAnswer = 'refused';
      await dialog.getByRole('textbox').fill('A1B2C3');
      expect(await checkPhase('refused', 'Peça Outro Código')).toEqual(heightWhileAsking);
      await expectNoA11yViolations(page);
      tv.pairAnswer = 'ok';
      await dialog.getByRole('button', { name: 'Mostrar Outro Código' }).click();
      await dialog.getByRole('textbox').fill('A1B2C3');
      expect(await checkPhase('pairing', 'Pareando…')).toEqual(heightWhileAsking);
      await emitSse(page, 'tv.state', HOT_STATE);
      expect(await checkPhase('done', 'TV Pareada')).toEqual(heightWhileAsking);
      await expect(dialog).toHaveCount(0);
    });

    if (large) continue;

    test(`pairing errors fit at ${width}px in ${theme}`, async ({ page, context }) => {
      test.skip(test.info().project.name !== 's23-fe', 'layout is covered on Chromium');
      await page.setViewportSize({ width, height });
      await page.emulateMedia({ colorScheme: theme });
      await openTv(page, context);
      const dialog = page.locator('app-tv-pair-sheet dialog');
      const failures = [
        ['wait', 'Espere um Instante', 429, 'rate-limited'],
        ['unreachable', 'A TV Não Respondeu', 503, 'agent-offline'],
        ['failed', 'Não Deu Certo', 500, 'command-failed'],
        ['unsupported', 'Pareamento Indisponível', 409, 'pair-unsupported'],
        ['forbidden', 'Só Quem Administra', 403, 'forbidden'],
      ] as const;
      let initial: number[] | undefined;
      for (const [phase, title, status, kind] of failures) {
        await page.route(
          '**/pair*',
          (route) =>
            route.fulfill({
              status,
              contentType: 'application/problem+json',
              json: { type: `https://uniover.app/problems/${kind}`, status },
            }),
          { times: 1 },
        );
        await activatePairing(page);
        const size = await measure(page, dialog, title);
        initial ??= size;
        expect(size).toEqual(initial);
        await capture(page, width, theme, phase);
        await dialog.getByRole('button', { name: 'Fechar' }).click();
        await expect(dialog).toHaveCount(0);
      }
      await page.clock.install();
      await activatePairing(page);
      await dialog.getByRole('textbox').fill('A1B2C3');
      await expect(dialog.getByRole('heading', { name: 'Pareando…' })).toBeVisible();
      await page.clock.fastForward(21_000);
      await measure(page, dialog, 'A TV Não Aceitou');
      await capture(page, width, theme, 'unconfirmed');
    });
  }
}
