import { Page } from '@playwright/test';
import { Stack, asGuest, bootStack, hold, open } from '../catalog/catalog-setup';
import { seedSettings } from '../catalog/catalog-seed';
import { expect, expectNoHorizontalScroll, screenshot, test } from '../fixtures';
import { injectRtcScreenMonitors, installFakeRtc } from '../pc/rtc-fake';
import {
  afterFrames,
  expectNoA11yViolations,
  settle,
  smallTargets,
} from '../screens/screen-helpers';

// Playwright does not intercept what goes through the service worker.
test.use({ serviceWorkers: 'block' });

const ROLES = ['administrator', 'guest'] as const;
const SCHEMES = ['light', 'dark'] as const;
const WIDTHS = [360, 412, 1280] as const;
/** Where the pictures of the list go, when asked. */
const SHOTS = process.env['SETTINGS_SHOTS'];

let stack: Stack;

test.beforeEach(async ({ context, page }) => {
  stack = await bootStack(context, page);
  seedSettings(stack);
});

const signIn = (role: (typeof ROLES)[number]) => {
  if (role === 'guest')
    asGuest(stack.identity, ['module:tv', 'tv:control', 'module:pc', 'module:training']);
};
const card = (page: Page) => page.locator('app-theme-segment .themes');
const choice = (page: Page, name: string) =>
  page.locator('app-theme-segment label', { hasText: name });
const theme = (page: Page) => page.locator('html');

/** Names of the animations that run now, the ones of a View Transition included. */
const running = (page: Page) =>
  page.evaluate(() =>
    document
      .getAnimations()
      .filter((a) => a.playState === 'running')
      .map((a) => (a as CSSAnimation).animationName ?? (a as CSSTransition).transitionProperty),
  );

for (const role of ROLES) {
  for (const scheme of SCHEMES) {
    test(`the list fits at 360, 412 and 1280 px, for the ${role}, ${scheme}`, async ({ page }) => {
      signIn(role);
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
      for (const width of WIDTHS) {
        await page.setViewportSize({ width, height: 740 });
        await open(page, '/ajustes');
        await expectNoHorizontalScroll(page);
        expect(await smallTargets(page)).toEqual([]);
        await expectNoA11yViolations(page);
        if (SHOTS)
          await screenshot(page, `${SHOTS}/list-${role}-${width}-${scheme}.png`, {
            fullPage: true,
          });
      }
    });
  }

  test(`the theme is the first control of the page and stays while searching, for the ${role}`, async ({
    page,
  }) => {
    signIn(role);
    await open(page, '/ajustes');
    const first = page.locator('main').locator('a, button, input').first();
    await expect(first).toHaveAttribute('value', 'light');
    const before = (await card(page).boundingBox())!;
    for (const typed of ['tv', 'xyzzy', '']) {
      await page.getByRole('searchbox').fill(typed);
      await settle(page);
      expect(await card(page).boundingBox()).toEqual(before);
    }
  });
}

test('the theme card has the corner and the line of the PC screen frame', async ({ page }) => {
  const frameOf = (selector: string) =>
    page
      .locator(selector)
      .first()
      .evaluate((element) => {
        const style = getComputedStyle(element);
        return [style.borderRadius, style.borderTop, style.borderLeft, style.backgroundColor];
      });
  stack.pc.status = { ...stack.pc.status, capabilities: ['pc.rtc.v1', 'pc.screen.v1'] };
  await installFakeRtc(page, { caps: [] });
  await page.goto('/pc/tela');
  await injectRtcScreenMonitors(page, [{ id: 1, primary: true, width: 1920, height: 1080 }]);
  const frame = await frameOf('app-pc-screen-page .frame.pc-frame');
  expect(frame[0]).toBe('24px');
  for (const path of ['/ajustes', '/ajustes/aparencia']) {
    await open(page, path);
    expect(await frameOf('app-theme-segment .themes'), path).toEqual(frame);
  }
});

test('no layout shift when the list arrives: the drawings have the places of the list', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 1000 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addInitScript(() => {
    const shifts: number[] = [];
    Object.assign(window, { shifts });
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries())
        shifts.push((entry as unknown as { value: number }).value);
    }).observe({ type: 'layout-shift', buffered: true });
  });
  const places = (target: Page, selectors: readonly string[]) =>
    target.evaluate(
      (all) =>
        all.map((selector) =>
          Array.from(document.querySelectorAll(selector), (element) => {
            const { top, height } = element.getBoundingClientRect();
            return [Math.round(top), Math.round(height)];
          }).slice(0, 4),
        ),
      selectors,
    );

  // While the session is not confirmed, the drawing of the page covers it: the one of the HTML, then the same one of the app.
  const release = await hold(page, '**/api/v1/identity/me');
  await page.goto('/ajustes');
  await page.locator('app-update-skeleton .bs-settings').waitFor({ state: 'attached' });
  const drawn = (root: string) =>
    places(
      page,
      ['.bs-theme-choices', '.bs-input', '.bs-group'].map((name) => `${root} .bs-settings ${name}`),
    );
  const [fromHtml, fromApp] = [await drawn('#boot-skeleton'), await drawn('app-update-skeleton')];
  release();
  await page.locator('[data-screen-ready="settings"]').waitFor();
  await settle(page);
  const shown = await places(page, ['.themes', '.search .ui-input', '.section .ui-group']);
  expect(shown.map((found) => found.length)).toEqual([1, 1, 4]);
  expect(fromHtml).toEqual(shown);
  expect(fromApp).toEqual(shown);
  expect(await page.evaluate(() => (window as unknown as { shifts: number[] }).shifts)).toEqual([]);
});

test('opening /ajustes#tema shows the theme; /ajustes/aparencia still opens', async ({ page }) => {
  await open(page, '/ajustes#tema');
  await expect(card(page)).toBeInViewport({ ratio: 1 });
  await expect(page.locator('#tema')).toBeFocused();
  await open(page, '/ajustes/aparencia');
  await expect(page.getByRole('heading', { level: 1, name: 'Aparência' })).toBeVisible();
  await expect(card(page)).toBeInViewport({ ratio: 1 });
});

test.describe('the change of theme', () => {
  test.beforeEach(({ page }) => page.emulateMedia({ colorScheme: 'light' }));

  test('the colors fade while the piece slides and the light laps, and a tap still works', async ({
    page,
  }) => {
    // The first choice of the visit: the only one with the light.
    await open(page, '/ajustes');
    const background = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    const light = await background();
    // Every color of the theme, the piece and the light run together; held still, half way, to look at them.
    await page.evaluate(() => {
      document.addEventListener(
        'change',
        () =>
          requestAnimationFrame(() => {
            for (const animation of document.getAnimations()) {
              animation.pause();
              animation.currentTime = Number(animation.effect!.getComputedTiming().duration) / 2;
            }
          }),
        { once: true },
      );
    });
    await choice(page, 'Escuro').click();
    await expect(theme(page)).toHaveAttribute('data-theme', 'dark');
    const held = () =>
      page.evaluate(() =>
        document
          .getAnimations()
          .filter((a) => a.playState === 'paused')
          .map((a) => (a as CSSTransition).transitionProperty ?? 'animation'),
      );
    await expect
      .poll(held)
      .toEqual(expect.arrayContaining(['--a-bg', '--a-surface', '--a-ink', 'transform']));
    const middle = await background();
    expect([light, 'rgb(16, 21, 18)']).not.toContain(middle);
    await expect(page.locator('app-theme-segment .ui-sweep')).toHaveClass(/sweep( |$)/);

    // A real tap in the middle of it: nothing takes it.
    const box = (await choice(page, 'Claro').boundingBox())!;
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await expect(theme(page)).toHaveAttribute('data-theme', 'light');
    // What is still held goes on, so the page can come to rest.
    await page.evaluate(() => {
      for (const animation of document.getAnimations())
        if (animation.playState === 'paused') animation.play();
    });
    await settle(page);
    expect(await background()).toBe(light);
  });

  test('the light laps at the first choice of a visit only, in both pages', async ({ page }) => {
    await page.addInitScript(() => {
      const laps: string[] = [];
      Object.assign(window, { laps });
      document.addEventListener('animationstart', (event) => {
        if (event.animationName.endsWith('ring-sweep-turn')) laps.push(location.pathname);
      });
    });
    const laps = () => page.evaluate(() => (window as unknown as { laps: string[] }).laps);
    const choose = async (name: string, value: string) => {
      await choice(page, name).click();
      await expect(theme(page)).toHaveAttribute('data-theme', value);
      await settle(page);
    };
    await open(page, '/ajustes');
    expect(await laps()).toEqual([]);
    await choose('Escuro', 'dark');
    expect(await laps()).toEqual(['/ajustes']);
    await choose('Claro', 'light');
    expect(await laps()).toEqual(['/ajustes']);

    // The other page, without loading the app again.
    await page.evaluate(() => {
      history.pushState(null, '', '/ajustes/aparencia');
      dispatchEvent(new PopStateEvent('popstate'));
    });
    await expect(page.getByRole('heading', { level: 1, name: 'Aparência' })).toBeVisible();
    await choose('Escuro', 'dark');
    expect(await laps()).toEqual(['/ajustes']);

    // The app loaded anew is a new visit.
    await open(page, '/ajustes/aparencia');
    await choose('Claro', 'light');
    expect(await laps()).toEqual(['/ajustes/aparencia']);
  });

  test('three fast choices of theme end in the last one', async ({ page }) => {
    await open(page, '/ajustes');
    await page.evaluate(() => {
      const seen: string[] = [];
      Object.assign(window, { seen });
      new MutationObserver(() => {
        const now = document.documentElement.dataset['theme']!;
        if (now !== seen.at(-1)) seen.push(now);
      }).observe(document.documentElement, { attributeFilter: ['data-theme'] });
    });
    for (const name of ['Escuro', 'Claro', 'Escuro']) {
      const box = (await choice(page, name).boundingBox())!;
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    }
    await settle(page);
    await expect(page.getByRole('radio', { name: 'Escuro' })).toBeChecked();
    // Each tap arrived: none was lost in the change of the one before.
    expect(await page.evaluate(() => (window as unknown as { seen: string[] }).seen)).toEqual([
      'dark',
      'light',
      'dark',
    ]);
  });

  test('without View Transitions the theme still changes', async ({ page }) => {
    await page.addInitScript(() => {
      Reflect.deleteProperty(Document.prototype, 'startViewTransition');
    });
    await open(page, '/ajustes');
    await choice(page, 'Escuro').click();
    await expect(theme(page)).toHaveAttribute('data-theme', 'dark');
  });

  test('reduced motion: no animation runs', async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
    await open(page, '/ajustes');
    expect(await running(page)).toEqual([]);
    await choice(page, 'Escuro').click();
    await expect(theme(page)).toHaveAttribute('data-theme', 'dark');
    expect(await running(page)).toEqual([]);
    await page.getByRole('searchbox').fill('tv');
    await expect(page.locator('.results')).toBeVisible();
    expect(await running(page)).toEqual([]);
  });
});
