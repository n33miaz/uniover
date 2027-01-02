import type { BrowserContext, Page } from '@playwright/test';
import { mockIdentityApi } from '../auth/identity-mock';
import { expect, expectNoHorizontalScroll, test } from '../fixtures';
import { expectNoA11yViolations, settle, smallTargets } from '../screens/screen-helpers';
import { type TvMock, installFakeEventSource, mockTvApi } from './tv-mock';

// The API is simulated by routes, which do not see what goes through the service worker.
test.use({ serviceWorkers: 'block' });

const SALA = '33333333-3333-4333-8333-333333333333';
const EXPECT_MS = 31_000;

/** The PC of the account is on the bedroom TV; the one of the living room is off, so the PC does not find it. */
async function openParked(page: Page, context: BrowserContext): Promise<TvMock> {
  const identity = await mockIdentityApi(context);
  identity.loggedIn = true;
  const tv = await mockTvApi(context, identity);
  tv.tvs = [
    {
      id: SALA,
      name: 'Sala',
      isDefault: true,
      isOwner: true,
      agentSlug: null,
      kind: 'samsung',
      online: false,
      capabilities: [],
      appOnly: true,
      away: true,
    },
    {
      id: '22222222-2222-4222-8222-222222222222',
      name: 'Quarto',
      isDefault: false,
      isOwner: true,
      agentSlug: 'pc-quarto',
      kind: 'android',
      online: true,
      capabilities: ['tv.remote', 'tv.kind.android'],
    },
  ];
  tv.powerOnOutcome = 'waking';
  await context.route(`**/api/v1/tv/tvs/${SALA}/open*`, (route) =>
    route.fulfill({ json: { status: 'not_found', tvId: null, pc: 'Notebook', inUseTv: null } }),
  );
  await installFakeEventSource(page);
  await page.clock.install();
  await page.goto('/tv');
  await expect(page.getByRole('heading', { name: 'PC em outra TV' })).toBeVisible();
  await expect(page.getByText('não encontrou esta TV agora')).toBeVisible();
  return tv;
}

const turnOn = (page: Page) => page.getByRole('button', { name: 'Ligar a TV', exact: true });
const waiting = (page: Page) => page.getByRole('button', { name: 'Ligando a TV', exact: true });

async function check(page: Page, name: string) {
  await settle(page);
  await expectNoHorizontalScroll(page);
  expect(await smallTargets(page)).toEqual([]);
  await expectNoA11yViolations(page);
  // Chromium only: a picture in WebKit breaks the security policy of the page.
  const directory = process.env['TV_PARKED_SCREENSHOTS'];
  if (directory && test.info().project.name === 's23-fe') {
    await page.screenshot({ path: `${directory}/${name}.png` });
  }
}

for (const size of [
  { width: 360, height: 780 },
  { width: 768, height: 1024 },
  { width: 1280, height: 800 },
]) {
  for (const colorScheme of ['light', 'dark'] as const) {
    test(`asks, waits and says what to do at ${size.width}px in ${colorScheme}`, async ({
      page,
      context,
    }) => {
      await page.setViewportSize(size);
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
      const tv = await openParked(page, context);
      const name = `${size.width}-${colorScheme}`;
      expect(tv.count('/power/on')).toBe(0);
      await check(page, `${name}-1-off`);

      await turnOn(page).click();
      await expect(waiting(page).locator('.ui-spinner')).toBeVisible();
      await waiting(page).dispatchEvent('click');
      expect(tv.count('/power/on')).toBe(1);
      await check(page, `${name}-2-waiting`);

      await page.clock.runFor(EXPECT_MS);
      await expect(
        page.getByText('A TV não ligou. Ligue-a uma vez pelo controle dela'),
      ).toBeVisible();
      expect(tv.count('/power/on')).toBe(2);
      await check(page, `${name}-3-silent`);
    });
  }
}

test('says that the TV is on when its PC reads it', async ({ page, context }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const tv = await openParked(page, context);
  await turnOn(page).click();
  await expect(waiting(page)).toBeVisible();
  tv.powerOnOutcome = 'already_on';
  await page.clock.runFor(EXPECT_MS);
  await expect(page.locator('section.empty')).toContainText('TV ligada');
  await expect(turnOn(page)).toBeVisible();
  await check(page, 'on');
});
