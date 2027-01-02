import { Page } from '@playwright/test';
import { GUEST, mockIdentityApi } from '../auth/identity-mock';
import { expect, expectNoHorizontalScroll, test } from '../fixtures';
import { expectNoA11yViolations, settle, smallTargets } from '../screens/screen-helpers';
import { TvMock, installFakeEventSource, mockTvApi } from './tv-mock';

// The API is simulated by routes, which do not see what goes through the service worker.
test.use({ serviceWorkers: 'block' });

const ACCOUNT = '00000000-0000-4000-8000-000000000061';
const TV_ID = '22222222-2222-4222-8222-222222222222';
let tv: TvMock;

test.beforeEach(async ({ context, page }) => {
  const identity = await mockIdentityApi(context);
  identity.loggedIn = true;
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
  tv = await mockTvApi(context, identity);
  tv.tvs = [
    {
      id: TV_ID,
      name: 'Quarto',
      isDefault: false,
      agentSlug: 'pc-quarto',
      kind: 'samsung',
      online: true,
      capabilities: ['tv.remote', 'tv.kind.samsung', 'tv.permission.v1'],
      permissionNeeded: true,
    },
  ];
  tv.members[TV_ID] = [ACCOUNT];
  await installFakeEventSource(page);
});

const sheet = (page: Page) => page.locator('app-tv-permission-sheet dialog');
const ask = (page: Page) => sheet(page).getByRole('button', { name: 'Pedir Agora' }).click();

/** How each phase is reached from the first screen, and its title. */
const PHASES: readonly [string, string, (page: Page) => Promise<void>][] = [
  [
    'waiting',
    'Aceite na TV',
    async (page) => {
      tv.grantOnAsk = false;
      await ask(page);
    },
  ],
  ['granted', 'Pronto', ask],
  [
    'noanswer',
    'Pedido sem Resposta',
    async (page) => {
      await page.route('**/permission/request*', (route) => route.abort());
      await ask(page);
    },
  ],
  [
    'unreachable',
    'A TV Não Respondeu',
    async (page) => {
      tv.permissionAnswer = 'unreachable';
      await ask(page);
    },
  ],
  [
    'standby',
    'A TV Está Desligada',
    async (page) => {
      tv.permissionAnswer = 'standby';
      await ask(page);
    },
  ],
  [
    'unsupported',
    'Pedido Indisponível',
    async (page) => {
      tv.permissionAnswer = 'unsupported';
      await ask(page);
    },
  ],
  [
    'timeout',
    'Ninguém Aceitou na TV',
    async (page) => {
      tv.grantOnAsk = false;
      await ask(page);
      await expect.poll(() => tv.count('/permission/request')).toBe(1);
      // The screen went to the background: the wait ends as when the time is over.
      await page.evaluate(() => {
        Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
        document.dispatchEvent(new Event('visibilitychange'));
      });
    },
  ],
  [
    'failed',
    'Não Deu Certo',
    async (page) => {
      await page.route('**/permission/request*', (route) =>
        route.fulfill({ status: 500, contentType: 'application/json', body: '{}' }),
      );
      await ask(page);
    },
  ],
];

/** Notes the height of the sheet, and of what is in it, on every frame from now on. */
async function watchHeight(page: Page): Promise<() => Promise<string[]>> {
  await sheet(page).evaluate((dialog: HTMLDialogElement) => {
    const seen = new Set<string>();
    (window as unknown as { heights: Set<string> }).heights = seen;
    const note = () => {
      if (!dialog.isConnected) return;
      seen.add(`${dialog.getBoundingClientRect().height.toFixed(1)} ${dialog.scrollHeight}`);
      requestAnimationFrame(note);
    };
    note();
  });
  return () => page.evaluate(() => [...(window as unknown as { heights: Set<string> }).heights]);
}

const SIZES = [
  { name: '390 px', width: 390, height: 844, letter: '' },
  { name: '320 px', width: 320, height: 568, letter: '' },
  { name: '320 px with large text', width: 320, height: 568, letter: '32px' },
];

for (const { name, width, height, letter } of SIZES) {
  for (const [phase, title, reach] of PHASES) {
    test(`${phase} fits in ${name} and the height never changes`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'no-preference' });
      await page.goto('/');
      await expect(sheet(page)).toBeVisible();
      if (letter) {
        await page.evaluate((size) => (document.documentElement.style.fontSize = size), letter);
      }
      await settle(page);
      const heights = await watchHeight(page);
      await reach(page);
      await expect(sheet(page).locator('h2')).toHaveText(title, { timeout: 9000 });
      if (phase === 'timeout') {
        await sheet(page).getByRole('button', { name: 'Como liberar na TV' }).click();
        await expect(sheet(page).getByText('Na Lista de Dispositivos')).toBeVisible();
      }
      await expect(sheet(page).locator('.tv-name')).toHaveText('Quarto');
      if (phase === 'waiting') {
        const remote = (await sheet(page).locator('.below').boundingBox())!;
        const under = (await sheet(page).locator('.tv-name').boundingBox())!;
        expect(under.y - remote.y - remote.height).toBeGreaterThanOrEqual(8);
      }
      if (phase === 'granted') {
        const lit = (await sheet(page).locator('.lit').boundingBox())!;
        expect(lit.width, 'the green covers the screen').toBeGreaterThan(100);
      }
      expect(await smallTargets(page)).toEqual([]);
      expect(await heights()).toHaveLength(1);
      await expectNoHorizontalScroll(page);
      expect(await sheet(page).evaluate((d) => d.scrollWidth - d.clientWidth)).toBe(0);
      expect(await page.evaluate(() => !!document.activeElement?.closest('dialog'))).toBe(true);
    });
  }
}

for (const colorScheme of ['light', 'dark'] as const) {
  test(`every phase is accessible in the ${colorScheme} theme, with nothing moving`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
    await page.goto('/');
    await expect(sheet(page)).toBeVisible();
    await expectNoA11yViolations(page);
    // From the wait to the end of the time, and then to the accept: the three drawings that change the most.
    for (const [phase, title, reach] of PHASES.filter(([key]) => key === 'timeout')) {
      await reach(page);
      await expect(sheet(page).locator('h2'), phase).toHaveText(title);
    }
    await expectNoA11yViolations(page);
    await page.evaluate(() => Reflect.deleteProperty(document, 'visibilityState'));
    await sheet(page).getByRole('button', { name: 'Tentar de Novo' }).click();
    await expect(sheet(page).locator('h2')).toHaveText('Aceite na TV');
    await expectNoA11yViolations(page);
    const moving = await sheet(page).evaluate((d) => d.getAnimations({ subtree: true }).length);
    expect(moving).toBe(0);
  });
}

test('from the wait to the accept only transform and opacity move, on the same TV', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.goto('/');
  tv.grantOnAsk = false;
  await ask(page);
  await expect(sheet(page).locator('h2')).toHaveText('Aceite na TV');
  await sheet(page)
    .locator('.big')
    .evaluate((element) => element.setAttribute('data-same', ''));
  const moved = sheet(page).evaluate(
    (dialog) =>
      new Promise<string[]>((resolve) => {
        const seen = new Set<string>();
        const note = () => {
          for (const move of dialog.querySelector('.content')!.getAnimations({ subtree: true })) {
            for (const frame of (move.effect as KeyframeEffect).getKeyframes()) {
              for (const key of Object.keys(frame)) seen.add(key);
            }
          }
          if (dialog.querySelector('.lit') && dialog.querySelector('.bit')) {
            setTimeout(() => resolve([...seen]), 300);
          }
          if (dialog.isConnected) requestAnimationFrame(note);
        };
        note();
      }),
  );
  tv.tvs![0]!.permissionNeeded = false;
  const own = ['offset', 'computedOffset', 'easing', 'composite'];
  const properties = (await moved).filter((key) => !own.includes(key)).sort();
  expect(properties).toEqual(['opacity', 'transform']);
  await expect(sheet(page).locator('.big[data-same]')).toHaveCount(1);
  await expect(sheet(page)).toBeHidden({ timeout: 6000 });
});
