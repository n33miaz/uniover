import type { Locator, Page } from '@playwright/test';
import { mockIdentityApi } from '../auth/identity-mock';
import { expect, expectNoHorizontalScroll, test } from '../fixtures';
import { expectNoA11yViolations, settle, smallTargets } from '../screens/screen-helpers';
import { installFakeEventSource, mockTvApi } from '../tv/tv-mock';
import { type PcMock, READY, mockPcApi } from './pc-mock';
import { injectRtcScreenFrame, injectRtcScreenMonitors, installFakeRtc } from './rtc-fake';

// The API is mocked by the Playwright routes, which do not see what goes through the service worker.
test.use({ serviceWorkers: 'block', viewport: { width: 390, height: 664 } });

const SUB_PAGES = ['/pc/controles', '/pc/area-de-transferencia', '/pc/midia'];
const TIMEOUT = { status: 504, kind: 'agent-timeout' };

let pc: PcMock;

test.beforeEach(async ({ context, page }) => {
  const identity = await mockIdentityApi(context);
  identity.loggedIn = true;
  pc = await mockPcApi(context, identity);
  pc.status = {
    ...READY,
    capabilities: [
      'pc.rtc.v1',
      'pc.screen.v1',
      'pc.abs.v1',
      'pc.clipboard.v1',
      'pc.clipboard.read.v1',
      'pc.power.v2',
    ],
  };
  await mockTvApi(context, identity);
  await installFakeEventSource(page);
  await installFakeRtc(page);
});

const MONITORS = [
  { id: 1, primary: true, width: 1920, height: 1080 },
  { id: 2, primary: false, width: 1920, height: 1080 },
];

/** The screen with an image of a PC that has two monitors. */
async function openScreen(page: Page) {
  await open(page, '/pc/tela');
  await expect(page.locator('app-pc-screen-page .loading')).toBeVisible({ timeout: 15_000 });
  await injectRtcScreenMonitors(page, MONITORS);
  await injectRtcScreenFrame(page, 1280, 720, 1);
  await expect(page.locator('canvas[aria-label="Tela do PC"]')).toBeVisible();
}

async function open(page: Page, path = '/pc') {
  await page.goto(path);
  await expect(page.locator('.pc[data-phase="ready"]')).toBeVisible();
  await settle(page);
}

const openMenu = async (page: Page) => {
  await page.getByRole('button', { name: 'Mais opções', exact: true }).click();
  return page.getByRole('dialog', { name: 'Mais opções' });
};

test('the menu does not list itself: settings open from it, over the page', async ({ page }) => {
  await open(page);
  const menu = await openMenu(page);
  await expect(menu.getByRole('button', { name: 'Mais opções' })).toHaveCount(0);
  await menu.getByRole('button', { name: 'Ajustes', exact: true }).click();
  const sheet = page.getByRole('dialog', { name: 'Ajustes' });
  await expect(sheet.getByRole('switch', { name: 'Manter a tela acesa' })).toBeAttached();
  await expect(page).toHaveURL(/\/pc\/?$/);
  await page.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);
});

test('a failure of the power window is told once', async ({ page }) => {
  await open(page, '/pc/energia');
  pc.commandFailure = TIMEOUT;
  await page.getByRole('button', { name: 'Mais opções', exact: true }).last().click();
  await page.getByRole('button', { name: 'Bloquear' }).click();
  await expect(page.getByRole('alert')).toHaveText(['O PC não respondeu a tempo.']);
});

test('a failure in the transfer sheet is told once', async ({ page }) => {
  await open(page);
  await page.locator('app-pc-bottom-keys [data-key="clipboard"]').click();
  pc.commandFailure = TIMEOUT;
  await page.getByRole('button', { name: 'Ler do PC' }).click();
  await expect(page.getByRole('dialog').getByRole('alert')).toHaveCount(1);
});

test('the sheets of the remote share one box, and the ones that explain play their way out', async ({
  page,
}) => {
  await open(page);
  const look = (sheet: Locator) =>
    sheet.evaluate((dialog) => {
      const { borderRadius, backgroundColor, boxShadow } = getComputedStyle(dialog);
      const backdrop = getComputedStyle(dialog, '::backdrop').backgroundColor;
      return { borderRadius, backgroundColor, boxShadow, backdrop };
    });
  const seen: Record<string, Awaited<ReturnType<typeof look>>> = {};
  const menu = await openMenu(page);
  seen['menu'] = await look(menu);
  for (const name of ['Gestos', 'Ajustes']) {
    const from = name === 'Gestos' ? menu : await openMenu(page);
    await from.getByRole('button', { name }).click();
    const sheet = page.getByRole('dialog', { name });
    seen[name] = await look(sheet);
    await settle(page);
    const leaving = await sheet.evaluate((dialog) => {
      dialog.dispatchEvent(new Event('cancel', { cancelable: true }));
      return dialog.isConnected && dialog.classList.contains('closing');
    });
    expect(leaving, name).toBe(true);
    await expect(sheet).toHaveCount(0);
  }
  for (const [name, box] of Object.entries(seen)) {
    expect(box, name).toEqual({ ...seen['menu'], borderRadius: '28px 28px 0px 0px' });
  }
});

test('every key over the image is a whole touch target, and none covers another', async ({
  page,
}) => {
  await openScreen(page);
  const keys = page.locator('app-pc-screen-page .corner button');
  await expect(keys).toHaveCount(3);
  await settle(page);
  expect(await smallTargets(page)).toEqual([]);
  const boxes = await keys.evaluateAll((nodes) =>
    nodes.map((node) => node.getBoundingClientRect().toJSON()),
  );
  for (const [at, box] of boxes.entries()) {
    if (at > 0) expect(box.left).toBeGreaterThanOrEqual(boxes[at - 1].right);
  }
});

test('in full screen the keys above the image take one row', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await openScreen(page);
  await (await openMenu(page)).getByRole('button', { name: 'Tela Cheia' }).click();
  const keys = page.locator('app-pc-screen-controls button');
  await expect(keys).toHaveCount(3);
  const tops = await keys.evaluateAll((nodes) =>
    nodes.map((node) => Math.round(node.getBoundingClientRect().top)),
  );
  expect(new Set(tops).size).toBe(1);
  await expectNoHorizontalScroll(page);
});

test('the content of every page starts at the same height', async ({ page }) => {
  const tops: Record<string, number> = {};
  for (const path of SUB_PAGES) {
    await open(page, path);
    tops[path] = await page
      .locator('app-pc-page router-outlet + * button, app-pc-page router-outlet + * a')
      .first()
      .evaluate((node) => {
        const first = node.closest('ul, .ui-card, .modes') ?? node;
        return Math.round(first.getBoundingClientRect().top);
      });
  }
  expect(new Set(Object.values(tops)).size, JSON.stringify(tops)).toBe(1);
});

test('a page of the control waits with the shape of its rows, in their place', async ({ page }) => {
  // The waiting shape has four rows; a page may have more, in the same places.
  const rowsOf = (group: Locator) =>
    group.locator('> *').evaluateAll((rows) =>
      rows.slice(0, 4).map((row) => {
        const { x, y, width, height } = row.getBoundingClientRect();
        return [x, y, width, height].map(Math.round);
      }),
    );
  let answer!: () => void;
  const held = new Promise<void>((resolve) => (answer = resolve));
  await page.route('**/api/v1/pc/status**', async (route) => {
    await held;
    await route.fallback();
  });
  await page.goto('/pc/controles');
  const wait = page.locator('app-pc-loading');
  await expect(wait).toBeVisible();
  await expect(wait.locator('.pad')).toHaveCount(0);
  const waiting = await rowsOf(wait.locator('.ui-group'));
  expect(waiting).toHaveLength(4);
  answer();
  const list = page.locator('app-pc-remotes-page .ui-group');
  await expect(list).toBeVisible();
  await settle(page);
  expect(waiting).toEqual(await rowsOf(list));
});

for (const [name, available, main] of [
  ['no PC', false, ['Conectar o PC']],
  ['a PC that is off', true, []],
] as const) {
  test(`${name}: the state is said once, and only a next step is a main action`, async ({
    page,
  }) => {
    pc.status = { available, online: false, apps: [] };
    await page.goto('/pc/controles');
    await expect(page.locator('app-pc-page .empty h2')).toBeVisible();
    await expect(page.locator('app-pc-page .ui-btn.primary')).toHaveText([...main]);
    // The title says it on the page; the word of the state is for the screen reader.
    await expect(page.locator('.status > .ui-visually-hidden')).toHaveCount(1);
    expect(await smallTargets(page)).toEqual([]);
    await expectNoA11yViolations(page);
  });
}

test('a failure is told once in Mídia, and inside the shortcuts sheet, where the person looks', async ({
  page,
}) => {
  // Only the cloud path: the direct one never reaches the mocked API.
  pc.status = { ...READY };
  await open(page, '/pc/midia');
  pc.commandFailure = TIMEOUT;
  await page.locator('[data-app="notas"]').click();
  await expect(page.getByRole('alert')).toHaveText(['O PC não respondeu a tempo.']);

  await open(page);
  await page.locator('app-pc-bottom-keys [data-key="shortcuts"]').click();
  const sheet = page.getByRole('dialog', { name: 'Atalhos' });
  await sheet.locator('[data-shortcut="copy"]').click();
  await expect(sheet.getByRole('alert')).toHaveText(['O PC não respondeu a tempo.']);
  await expect(page.locator('.notice.float')).toHaveCount(0);
});

test('at 360 px the four armed keys fit the shortcuts sheet, and the line of the typing is whole', async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await open(page);
  await page.locator('app-pc-bottom-keys [data-key="keyboard"]').click();
  const hint = page.locator('.echo-hint');
  await expect(hint).toBeVisible();
  const lines = await hint.evaluate(
    (node) => node.getBoundingClientRect().height / parseFloat(getComputedStyle(node).fontSize),
  );
  expect(lines).toBeLessThan(2);
  const bar = page.locator('app-pc-action-bar');
  for (const name of ['Ctrl', 'Shift', 'Alt', 'Win']) {
    await bar.getByRole('button', { name, exact: true }).click();
  }
  await bar.getByRole('button', { name: 'Atalhos' }).click();
  const sheet = page.getByRole('dialog', { name: 'Atalhos' });
  await expect(sheet.locator('.pill')).toHaveCount(4);
  await settle(page);
  const close = (await sheet.getByRole('button', { name: 'Fechar' }).boundingBox())!;
  expect(close.x + close.width).toBeLessThanOrEqual(360 - 16);
  expect(await smallTargets(page)).toEqual([]);
});

test('the chosen mode of Mídia slides, and stands still with reduced motion', async ({ page }) => {
  const motion = () =>
    page.locator('app-pc-media-page').evaluate((node) => ({
      pill: getComputedStyle(node.querySelector('.modes')!, '::before').transitionDuration,
      panel: getComputedStyle(node.querySelector('.panel > *')!).animationName,
    }));
  await open(page, '/pc/midia');
  await page.getByRole('tab', { name: 'Slides' }).click();
  expect(await motion()).toEqual({ pill: '0.2s', panel: 'ui-rise' });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  expect(await motion()).toEqual({ pill: '0s', panel: 'none' });
});
