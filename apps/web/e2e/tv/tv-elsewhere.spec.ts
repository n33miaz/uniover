import type { BrowserContext, Locator, Page } from '@playwright/test';
import { GUEST, mockIdentityApi } from '../auth/identity-mock';
import { expect, expectNoHorizontalScroll, test } from '../fixtures';
import { expectNoA11yViolations, settle, smallTargets } from '../screens/screen-helpers';
import { HOT_STATE, emitSse, installFakeEventSource, mockTvApi, waitForTvStream } from './tv-mock';

// The API is simulated by routes, which do not see what goes through the service worker.
test.use({ serviceWorkers: 'block' });

const ACCOUNT = '00000000-0000-4000-8000-000000000061';
const TV_ID = '22222222-2222-4222-8222-222222222222';
const TITLE = 'O PC Está em Outra TV';
const NOT_PAIRED = { ...HOT_STATE, connection: 'not_paired' };

/** `may`: the administrator. The other account has the module and did not pair the PC of this TV. */
async function setUp(
  page: Page,
  context: BrowserContext,
  may: boolean,
  asks: 'permission' | 'pair',
) {
  const identity = await mockIdentityApi(context);
  identity.loggedIn = true;
  if (!may) {
    identity.guests.push({
      id: ACCOUNT,
      displayName: 'Bia',
      email: GUEST.email,
      password: GUEST.password,
      createdAt: '2026-10-19T15:00:00Z',
      disabledAt: null,
      permissions: ['module:tv', 'tv:control'],
    });
    identity.role = 'guest';
  }
  const tv = await mockTvApi(context, identity);
  tv.tvs = [
    {
      id: TV_ID,
      name: 'Quarto',
      isDefault: true,
      agentSlug: 'pc-quarto',
      kind: asks === 'permission' ? 'samsung' : 'android',
      online: true,
      capabilities:
        asks === 'permission'
          ? ['tv.remote', 'tv.kind.samsung', 'tv.permission.v1']
          : ['tv.remote', 'tv.kind.android'],
      permissionNeeded: asks === 'permission',
    },
  ];
  tv.members[TV_ID] = [ACCOUNT];
  await context.route('**/api/v1/tv/config', (route) =>
    route.fulfill({
      json: { agents: [{ slug: 'pc-quarto', name: 'pc-do-quarto', online: true }] },
    }),
  );
  await context.route(`**/api/v1/tv/${asks === 'pair' ? 'pair' : 'permission/request'}*`, (route) =>
    route.fulfill({
      status: 502,
      contentType: 'application/problem+json',
      body: JSON.stringify({
        type: 'https://uniover.app/problems/command-failed',
        status: 502,
        agentError: 'tv_not_selected',
      }),
    }),
  );
  await installFakeEventSource(page);
  return tv;
}

async function openSheet(
  page: Page,
  context: BrowserContext,
  may: boolean,
  asks: 'permission' | 'pair',
) {
  const tv = await setUp(page, context, may, asks);
  // Only who paired the PC is offered the pairing: the other account loses the PC with the screen already open.
  if (!may && asks === 'pair')
    tv.ownPcs = [{ slug: 'pc-quarto', name: 'pc-do-quarto', online: true }];
  if (asks === 'permission') {
    await page.goto('/');
    const dialog = page.locator('app-tv-permission-sheet dialog');
    await expect(dialog).toBeVisible();
    await settle(page);
    return { tv, dialog, ask: () => dialog.getByRole('button', { name: 'Pedir Agora' }).click() };
  }
  tv.state = { ...NOT_PAIRED };
  await page.goto('/tv');
  await waitForTvStream(page, tv);
  await emitSse(page, 'tv.state', NOT_PAIRED);
  const dialog = page.locator('app-tv-pair-sheet dialog');
  return {
    tv,
    dialog,
    ask: async () => {
      const pair = page
        .locator('.tv-notice.shown')
        .getByRole('button', { name: 'Parear', exact: true });
      await expect(pair).toBeVisible();
      tv.ownPcs = [];
      await pair.click();
    },
  };
}

const height = (dialog: Locator) =>
  dialog.evaluate((element) => Math.round(element.getBoundingClientRect().height));

async function check(page: Page, dialog: Locator, name: string) {
  await expect(dialog.getByRole('heading', { name: TITLE })).toBeVisible();
  await settle(page);
  await expectNoHorizontalScroll(page);
  expect(await dialog.evaluate((d) => d.scrollWidth - d.clientWidth)).toBe(0);
  expect(await smallTargets(page)).toEqual([]);
  await expectNoA11yViolations(page);
  const directory = process.env['TV_ELSEWHERE_SCREENSHOTS'];
  if (directory) await page.screenshot({ path: `${directory}/${name}.png` });
}

const SIZES = [
  { width: 390, height: 844 },
  { width: 320, height: 568 },
];

for (const asks of ['permission', 'pair'] as const) {
  for (const size of SIZES) {
    for (const colorScheme of ['light', 'dark'] as const) {
      for (const may of [true, false]) {
        const who = may ? 'choose' : 'locked';
        test(`${asks}: ${who} at ${size.width}px in ${colorScheme}`, async ({ page, context }) => {
          await page.setViewportSize(size);
          await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
          const { dialog, ask } = await openSheet(page, context, may, asks);
          // The permission sheet is already open; the pairing one opens by the tap that is the request.
          const before = asks === 'permission' ? await height(dialog) : null;
          await ask();
          await check(page, dialog, `${asks}-${who}-${size.width}-${colorScheme}`);
          await expect(
            dialog.getByText(
              may
                ? 'Escolha esta TV e tente de novo.'
                : 'Peça a quem cuida do PC para escolher esta TV.',
              { exact: true },
            ),
          ).toBeVisible();
          await expect(dialog.getByRole('button', { name: 'Escolher Esta TV' })).toHaveCount(
            may ? 1 : 0,
          );
          if (before !== null) expect(await height(dialog)).toBe(before);
        });
      }
    }
  }

  test(`${asks}: the button opens "Conectar nova TV" searching by the PC of the TV`, async ({
    page,
    context,
  }) => {
    const { dialog, ask } = await openSheet(page, context, true, asks);
    await ask();
    await expect(dialog.getByRole('heading', { name: TITLE })).toBeVisible();
    const search = page.waitForRequest((request) =>
      request.url().includes('/tvs/nearby?agent=pc-quarto'),
    );
    await dialog.getByRole('button', { name: 'Escolher Esta TV' }).click();
    await expect(page.getByRole('dialog', { name: 'Conectar nova TV' })).toBeVisible();
    await expect(dialog).toBeHidden();
    await search;
    await expect(page).toHaveURL(/\/tv\/?$/);
  });
}
