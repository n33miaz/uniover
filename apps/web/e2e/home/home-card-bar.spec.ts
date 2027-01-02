import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Page } from '@playwright/test';
import { IdentityMock, OWNER, OWNER_ID, mockIdentityApi } from '../auth/identity-mock';
import { expect, expectNoHorizontalScroll, screenshot, test } from '../fixtures';
import {
  afterFrames,
  expectNoA11yViolations,
  settle,
  smallTargets,
} from '../screens/screen-helpers';
import { installFakeEventSource, mockTvApi } from '../tv/tv-mock';
import { mockHomeDevices } from './home-devices';
import { barIcon, bringModule } from './open-module';

// The routes of Playwright mock the API and do not see what goes through the service worker.
test.use({ serviceWorkers: 'block' });

const SIZES = [
  { width: 360, height: 640 },
  { width: 390, height: 790 },
  { width: 412, height: 915 },
  { width: 844, height: 390 },
  { width: 1280, height: 800 },
] as const;
const REST = 5 * 60_000;

let identity: IdentityMock;

test.beforeEach(async ({ context, page }) => {
  identity = await mockIdentityApi(context);
  identity.loggedIn = true;
  identity.soonModules = [];
  await mockHomeDevices(context, identity, await mockTvApi(context, identity), {
    available: true,
    online: true,
  });
  await installFakeEventSource(page);
});

const current = (page: Page) => page.locator('article.card.current');
const order = (page: Page) =>
  page
    .locator('app-home-module-bar [data-id]')
    .evaluateAll((items) => items.map((item) => item.getAttribute('data-id')));

async function openHome(page: Page) {
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 })).toContainText(
    OWNER.displayName.split(' ')[0],
  );
  await expect(barIcon(page, 'pc')).toBeVisible();
  await settle(page);
}

const middle = async (page: Page, selector: string) => {
  const box = (await page.locator(selector).boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2, box };
};

/** How far the middle of the current card is from the middle of the deck. */
const offCentre = async (page: Page) =>
  Math.abs(
    (await middle(page, 'article.card.current')).x - (await middle(page, 'app-home-deck')).x,
  );

async function swipe(page: Page, way: number) {
  const { x, y } = await middle(page, 'article.card.current');
  await page.mouse.move(x - way / 2, y);
  await page.mouse.down();
  await page.mouse.move(x + way / 2, y + 4, { steps: 8 });
  await page.mouse.up();
}

test('a tap on an icon brings its card, and the open button opens that module', async ({
  page,
}) => {
  await openHome(page);
  const card = await bringModule(page, 'shopping');
  await expect(card).toBeVisible();
  await expect(barIcon(page, 'shopping')).toHaveAttribute('aria-current', 'true');
  await page.getByRole('link', { name: 'Abrir Compras' }).click();
  await expect(page).toHaveURL(/\/compras$/);
  // The home comes back to the card used last.
  await page.goBack();
  await expect(current(page)).toHaveAttribute('data-module', 'shopping');
});

test('a press anywhere on the card opens the module, and the edge of the next card brings it', async ({
  page,
}) => {
  await openHome(page);
  const { box } = await middle(page, 'article.card.current');
  await page.mouse.click(box.x + box.width + 24, box.y + box.height / 2);
  await expect(current(page)).toHaveAttribute('data-module', 'training');
  await settle(page);
  const icon = await middle(page, 'article.card.current .ico');
  await page.mouse.click(icon.x, icon.y);
  await expect(page).toHaveURL(/\/treino/);
});

test('a swipe changes the card and the bar follows, and never opens a module', async ({ page }) => {
  await openHome(page);
  await swipe(page, -160);
  await expect(current(page)).toHaveAttribute('data-module', 'training');
  await expect(barIcon(page, 'training')).toHaveAttribute('aria-current', 'true');
  await settle(page);
  await swipe(page, 160);
  await expect(current(page)).toHaveAttribute('data-module', 'tv');
  await settle(page);
  // Past the first card there is nothing: it comes back.
  await swipe(page, 200);
  await settle(page);
  await expect(current(page)).toHaveAttribute('data-module', 'tv');
  expect((await current(page).boundingBox())!.x).toBeGreaterThanOrEqual(0);
  await expect(page).toHaveURL(/\/$/);
});

test('a new card can be asked for while the last one still slides', async ({ page }) => {
  await openHome(page);
  for (const id of ['training', 'pc', 'shopping']) await barIcon(page, id).click();
  await expect(current(page)).toHaveAttribute('data-module', 'shopping');
  await settle(page);
  expect(await offCentre(page)).toBeLessThanOrEqual(1);
});

test('the cards grow and clear under the finger as they get to the middle', async ({ page }) => {
  await openHome(page);
  await bringModule(page, 'training');
  await settle(page);
  const cards = () =>
    page.locator('.slot').evaluateAll((slots) =>
      slots.slice(0, 3).map((slot) => {
        const { left, right, width } = slot.getBoundingClientRect();
        const wide = (slot as HTMLElement).offsetWidth;
        const clear = Number(getComputedStyle(slot).opacity);
        return { left, right, grown: width / wide, clear };
      }),
    );
  const [before, middleCard, after] = await cards();
  expect(middleCard.grown).toBeCloseTo(1, 2);
  for (const side of [before, after]) {
    expect(side.grown).toBeCloseTo(0.9, 2);
    expect(side.clear).toBeCloseTo(0.55, 2);
  }
  // The edges of both neighbours are on the screen.
  expect(before.right).toBeGreaterThan(8);
  expect(after.left).toBeLessThan(page.viewportSize()!.width - 8);
  const { x, y, box } = await middle(page, 'article.card.current');
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x - box.width / 2, y, { steps: 6 });
  await afterFrames(page);
  const [, leaves, comes] = await cards();
  expect(leaves.grown).toBeCloseTo(0.95, 1);
  expect(comes.grown).toBeCloseTo(leaves.grown, 1);
  expect(comes.clear).toBeCloseTo(leaves.clear, 1);
  await page.mouse.up();
  await expect(current(page)).toHaveAttribute('data-module', 'shopping');
  await settle(page);
  expect(await offCentre(page)).toBeLessThanOrEqual(1);
  expect(await page.locator('.slot[style*="scale"], .ico[style*="translate"]').count()).toBe(0);
});

test('holding and dragging an icon changes the order, and it is there after reloading', async ({
  page,
}) => {
  await openHome(page);
  const before = await order(page);
  expect(before).toEqual(['tv', 'training', 'shopping', 'videos', 'pc']);
  const from = await middle(page, 'app-home-module-bar [data-id="tv"]');
  const to = await middle(page, 'app-home-module-bar [data-id="videos"]');
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.waitForTimeout(450);
  await page.mouse.move(to.x + 10, to.y, { steps: 15 });
  await expect.poll(() => order(page)).toEqual(['training', 'shopping', 'videos', 'tv', 'pc']);
  await page.mouse.up();
  await expect(page).toHaveURL(/\/$/);
  await expect(current(page)).toHaveAttribute('data-module', 'tv');
  await expect
    .poll(() => identity.preferences[OWNER_ID]?.home?.[0]?.id, 'saved in the account')
    .toBe('training');
  await page.reload();
  await expect.poll(() => order(page)).toEqual(['training', 'shopping', 'videos', 'tv', 'pc']);
});

test('the same by keyboard', async ({ page }) => {
  await openHome(page);
  await barIcon(page, 'tv').focus();
  await page.keyboard.press('Shift+ArrowRight');
  expect(await order(page)).toEqual(['training', 'tv', 'shopping', 'videos', 'pc']);
  await expect(page.locator('.said')).toHaveText('TV, posição 2 de 5');
  await expect(barIcon(page, 'tv')).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(current(page)).toHaveAttribute('data-module', 'shopping');
  await expect(barIcon(page, 'shopping')).toBeFocused();
});

test('a finger changes the card sideways, and up it scrolls the page', async ({ page }, info) => {
  test.skip(info.project.name !== 's23-fe', 'the touches are sent by the protocol of Chromium');
  // Lower than the home can be: the page scrolls.
  await page.setViewportSize({ width: 411, height: 420 });
  await openHome(page);
  const cdp = await page.context().newCDPSession(page);
  const drag = async (x: number, y: number) => {
    const start = { x: 200, y: 250 };
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [start] });
    for (let step = 1; step <= 8; step++) {
      const point = { x: start.x + (x * step) / 8, y: start.y + (y * step) / 8 };
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [point] });
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  };
  await drag(-150, 6);
  await expect(current(page)).toHaveAttribute('data-module', 'training');
  await settle(page);
  await drag(6, -120);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(20);
  await expect(current(page)).toHaveAttribute('data-module', 'training');
  await expect(page).toHaveURL(/\/$/);
});

test('a touch that is held drags the icon, and a quick one scrolls the bar', async ({
  page,
}, info) => {
  test.skip(info.project.name !== 's23-fe', 'the touches are sent by the protocol of Chromium');
  identity.soonModules = ['health', 'monitor', 'network', 'backup', 'notifications'];
  await openHome(page);
  const cdp = await page.context().newCDPSession(page);
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', x = 0, y = 0) =>
    cdp.send('Input.dispatchTouchEvent', {
      type,
      touchPoints: type === 'touchEnd' ? [] : [{ x, y }],
    });
  const scrolled = () => page.locator('.items').evaluate((list) => list.scrollLeft);
  const before = await order(page);
  let from = await middle(page, 'app-home-module-bar [data-id="shopping"]');
  await touch('touchStart', from.x, from.y);
  for (let step = 1; step <= 8; step++) await touch('touchMove', from.x - step * 12, from.y);
  await touch('touchEnd');
  await expect.poll(scrolled).toBeGreaterThan(20);
  expect(await order(page)).toEqual(before);

  // The bar may still glide after the finger left.
  await expect(async () => {
    await page.locator('.items').evaluate((list) => list.scrollTo(0, 0));
    await page.waitForTimeout(200);
    expect(await scrolled()).toBe(0);
  }).toPass();
  from = await middle(page, 'app-home-module-bar [data-id="training"]');
  await touch('touchStart', from.x, from.y);
  await page.waitForTimeout(450);
  for (let step = 1; step <= 8; step++) await touch('touchMove', from.x + step * 9, from.y);
  await expect(page.locator('app-home-module-bar .dragging')).toHaveCount(1);
  await afterFrames(page);
  expect(await scrolled()).toBe(0);
  await touch('touchEnd');
  expect(await order(page)).not.toEqual(before);
  await expect(page.locator('app-home-module-bar .dragging')).toHaveCount(0);
});

test('many modules: the bar scrolls sideways and the current one stays visible', async ({
  page,
}) => {
  identity.soonModules = ['health', 'monitor', 'network', 'backup', 'notifications'];
  await page.setViewportSize(SIZES[0]);
  await openHome(page);
  for (const id of ['notifications', 'network', 'tv']) {
    await page.locator('body').press('Escape');
    await barIcon(page, id).evaluate((icon: HTMLElement) => icon.click());
    await settle(page);
    const bar = (await page.locator('.items').boundingBox())!;
    const item = (await barIcon(page, id).boundingBox())!;
    expect(item.x, id).toBeGreaterThanOrEqual(bar.x - 0.5);
    expect(item.x + item.width, id).toBeLessThanOrEqual(bar.x + bar.width + 0.5);
  }
  await expectNoHorizontalScroll(page);
  expect(await smallTargets(page)).toEqual([]);
});

test('hiding the current module brings the next one', async ({ page }) => {
  await openHome(page);
  await bringModule(page, 'training');
  await page.getByRole('button', { name: 'Ordenar' }).click();
  const sheet = page.getByRole('dialog', { name: 'Personalizar' });
  await sheet.getByRole('switch', { name: 'Mostrar Treino na Início' }).click();
  await expect(current(page)).toHaveAttribute('data-module', 'shopping');
});

test('the light laps once, and not again before 5 minutes, with card changes and return from another screen', async ({
  page,
}) => {
  await page.clock.install();
  await page.addInitScript(() => {
    const laps = (((window as unknown as { laps: number }).laps = 0), window) as unknown as {
      laps: number;
    };
    document.addEventListener('animationstart', (event) => {
      if (event.animationName === 'ring-sweep-turn') laps.laps++;
    });
  });
  const laps = () => page.evaluate(() => (window as unknown as { laps: number }).laps);
  await page.goto('/');
  await expect(barIcon(page, 'pc')).toBeVisible();
  await expect.poll(laps).toBe(1);
  await expect(page.locator('.ui-sweep')).toHaveCount(0, { timeout: 8_000 });
  for (const id of ['training', 'shopping', 'tv']) await bringModule(page, id);
  await page.getByRole('link', { name: 'Configurações' }).click();
  await expect(page).toHaveURL(/\/ajustes/);
  await page.getByRole('button', { name: 'Voltar ao Início' }).click();
  await expect(current(page)).toBeVisible();
  await bringModule(page, 'training');
  await afterFrames(page);
  expect(await laps()).toBe(1);
  await page.clock.fastForward(REST);
  await bringModule(page, 'videos');
  await expect.poll(laps).toBe(2);
});

test('reduced motion: no animation and no light', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await openHome(page);
  await expect(page.locator('.ui-sweep')).toHaveCount(0);
  await barIcon(page, 'shopping').click();
  const moving = await page.evaluate(() =>
    document
      .getAnimations()
      .filter((animation) => Number(animation.effect?.getComputedTiming().duration) > 50)
      .map((animation) => (animation as CSSTransition).transitionProperty ?? 'animation')
      .filter((name) => name !== 'filter'),
  );
  expect(moving).toEqual([]);
  expect(await offCentre(page)).toBeLessThanOrEqual(1);
});

test('the slides move only with transform and opacity', async ({ page }) => {
  await openHome(page);
  // Each animation is noted when it starts: a slide lasts less than half a second, and a busy machine may draw no frame in it.
  await page.evaluate(() => {
    const changed = new Set<string>();
    (window as unknown as { changed: Set<string> }).changed = changed;
    const note = (effect: AnimationEffect | null) =>
      ((effect as KeyframeEffect | null)?.getKeyframes() ?? [])
        .flatMap((frame) => Object.keys(frame))
        .filter((name) => !['offset', 'computedOffset', 'easing', 'composite'].includes(name))
        .forEach((name) => changed.add(name));
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (...args) {
      const animation = animate.apply(this, args);
      note(animation.effect);
      return animation;
    };
    document.addEventListener('animationstart', ({ target }) => {
      // The shine of a card that is still loading is not part of a slide.
      if ((target as Element).matches('.ui-skeleton')) return;
      (target as Element).getAnimations({ subtree: true }).forEach(({ effect }) => note(effect));
    });
    document.addEventListener('transitionrun', ({ target, propertyName }) => {
      // The light of a pressed button or link is not part of a slide.
      const light = propertyName === 'filter' && (target as Element).matches('a, button');
      if (!light) changed.add(propertyName);
    });
  });
  const changed = () =>
    page.evaluate(() => [...(window as unknown as { changed: Set<string> }).changed]);
  await barIcon(page, 'shopping').click();
  await expect.poll(changed).toContain('translate');
  await settle(page);
  expect(
    (await changed()).filter(
      (name) => !['transform', 'translate', 'scale', 'rotate', 'opacity'].includes(name),
    ),
  ).toEqual([]);
});

test('no icon moves when the answer about the PC comes after the home is drawn', async ({
  page,
}) => {
  let answer!: () => void;
  const held = new Promise<void>((resolve) => (answer = resolve));
  await page.route('**/api/v1/pc/status*', async (route) => {
    await held;
    await route.fallback();
  });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  await expect(barIcon(page, 'videos')).toBeVisible();
  await settle(page);
  const places = () =>
    page.locator('app-home-module-bar [data-id]').evaluateAll((items) =>
      items.map((item) => {
        const { x, width } = item.getBoundingClientRect();
        return { id: item.getAttribute('data-id'), x, width };
      }),
    );
  await expect(barIcon(page, 'pc')).toHaveCount(0);
  const before = await places();
  answer();
  await expect(barIcon(page, 'pc')).toBeVisible();
  await settle(page);
  expect(await places()).toEqual(before);
});

for (const size of SIZES) {
  for (const colorScheme of ['light', 'dark'] as const) {
    test(`the home at ${size.width} x ${size.height}, ${colorScheme}: nothing cut, nothing jumps`, async ({
      page,
    }, info) => {
      await page.addInitScript(() => {
        const w = window as unknown as { shift: number };
        w.shift = 0;
        let pressed = Infinity;
        window.addEventListener(
          'pointerdown',
          (event) => (pressed = Math.min(pressed, event.timeStamp)),
          true,
        );
        if (!PerformanceObserver.supportedEntryTypes.includes('layout-shift')) return;
        new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) {
            const { value, hadRecentInput } = entry as unknown as {
              value: number;
              hadRecentInput: boolean;
            };
            // The browser counts the change of the viewport size as input for half a second: before the first press nothing
            // that moves was asked for by a person.
            if (!hadRecentInput || entry.startTime < pressed) w.shift += value;
          }
        }).observe({ type: 'layout-shift', buffered: true });
      });
      await page.setViewportSize(size);
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
      await openHome(page);
      await screenshot(
        page,
        `test-results/home-card/${size.width}x${size.height}-${colorScheme}-${info.project.name}.png`,
      );
      await expectNoHorizontalScroll(page);
      for (const selector of [
        '.home-topbar',
        'article.card.current .ico',
        'article.card.current h3',
        'article.card.current app-tv-home-card',
        'article.card.current .card-link',
        '.hint .edit',
        'app-home-module-bar .bar',
      ]) {
        const box = (await page.locator(selector).boundingBox())!;
        expect(box.x, selector).toBeGreaterThanOrEqual(0);
        expect(box.y, selector).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width, selector).toBeLessThanOrEqual(size.width);
        expect(box.y + box.height, selector).toBeLessThanOrEqual(size.height);
      }
      const card = (await current(page).boundingBox())!;
      const button = (await current(page).locator('.card-link').boundingBox())!;
      expect(button.y + button.height).toBeLessThanOrEqual(card.y + card.height);
      expect(card.width).toBeLessThanOrEqual(600);
      // The name of the current icon is over its highlight, whole inside it.
      const name = barIcon(page, 'tv').locator('.name');
      expect(
        await name.evaluate((text) => {
          const { x, y, width, height } = text.getBoundingClientRect();
          const list = text.closest<HTMLElement>('button')!;
          const box = list.getBoundingClientRect();
          return (
            getComputedStyle(text).position === 'relative' &&
            x >= box.x &&
            y + height <= box.bottom &&
            x + width <= box.right
          );
        }),
      ).toBe(true);
      // Past the column there is no neighbour.
      const deck = (await page.locator('app-home-deck').boundingBox())!;
      const past = { x: deck.x + deck.width + 20, y: deck.y + 20 };
      if (past.x < size.width) {
        expect(
          await page.evaluate(
            ({ x, y }) => document.elementFromPoint(x, y)?.closest('app-home-deck') ?? null,
            past,
          ),
        ).toBeNull();
      }
      expect(await smallTargets(page)).toEqual([]);
      await expectNoA11yViolations(page);
      await bringModule(page, 'pc');
      await expectNoA11yViolations(page);
      expect(
        await page.evaluate(() => (window as unknown as { shift: number }).shift),
      ).toBeLessThan(0.001);
    });
  }
}

test('wide screen: the arrows change the card and stay whole on the screen', async ({ page }) => {
  await page.setViewportSize(SIZES[4]);
  await openHome(page);
  await expect(page.getByRole('button', { name: 'Módulo anterior' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Próximo módulo' }).click();
  await expect(current(page)).toHaveAttribute('data-module', 'training');
  await expect(page.getByRole('button', { name: 'Próximo módulo' })).toBeFocused();
  await page.keyboard.press('ArrowLeft');
  await expect(current(page)).toHaveAttribute('data-module', 'tv');
});

for (const size of [SIZES[1], SIZES[3], SIZES[4]]) {
  test(`icon and name are at the same height in every card without controls, with and without a state, at ${size.width} x ${size.height}`, async ({
    page,
  }) => {
    identity.soonModules = ['health'];
    await page.setViewportSize(size);
    await openHome(page);
    // Only the TV and the PC have a state, and both have controls: without the code of its own the card of the TV has the
    // form of the others, with the state.
    await bringModule(page, 'training');
    await page.reload();
    await expect(barIcon(page, 'tv')).toBeVisible();
    await settle(page);
    await page.route('**/*.js', (route) => route.abort());
    await bringModule(page, 'tv');
    await expect(current(page).locator('.state')).toBeVisible();
    await settle(page);
    const cards = await page.locator('article.card:not(.with-controls)').evaluateAll((all) =>
      all.map((card) => {
        // The place inside the card: a neighbour is drawn smaller.
        const top = (selector: string) => card.querySelector<HTMLElement>(selector)!.offsetTop;
        return {
          id: card.getAttribute('data-module'),
          state: card.querySelector('.state') !== null,
          icon: top('.mark'),
          name: top('h3'),
        };
      }),
    );
    expect(cards.map((card) => card.id)).toContain('health');
    expect(new Set(cards.map((card) => card.state)).size, 'with and without a state').toBe(2);
    for (const card of cards) {
      expect(Math.abs(card.icon - cards[0].icon), `${card.id}: icon`).toBeLessThanOrEqual(0.5);
      expect(Math.abs(card.name - cards[0].name), `${card.id}: name`).toBeLessThanOrEqual(0.5);
    }
    await expectNoA11yViolations(page);
  });
}

const HELD = 'app-home-module-bar .held .icon';

async function hold(page: Page, id: string) {
  const from = await middle(page, `app-home-module-bar [data-id="${id}"] .icon`);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await expect(page.locator(HELD)).toBeVisible({ timeout: 2_000 });
  return from;
}

test('the dragged icon follows the finger in both directions and is above the others', async ({
  page,
}) => {
  await openHome(page);
  const from = await hold(page, 'training');
  const bar = (await page.locator('app-home-module-bar .bar').boundingBox())!;
  const at = async (x: number, y: number) => {
    await page.mouse.move(x, y, { steps: 6 });
    await settle(page);
    return middle(page, HELD);
  };
  let held = await at(from.x + 12, from.y - 14);
  expect(held.box.width, 'a little larger').toBeGreaterThan(from.box.width * 1.05);
  expect(Math.abs(held.x - from.x - 12)).toBeLessThanOrEqual(1);
  expect(Math.abs(held.y - from.y + 14)).toBeLessThanOrEqual(1);

  // Far up and far down it goes out by half of its height, and nothing of it is cut.
  held = await at(from.x + 12, from.y - 200);
  expect(Math.abs(bar.y - held.box.y - held.box.height / 2)).toBeLessThanOrEqual(1);
  expect(
    await page.locator(HELD).evaluate((icon) => {
      const clips: string[] = [];
      for (let up = icon.parentElement; up && up !== document.body; up = up.parentElement) {
        if (getComputedStyle(up).overflow !== 'visible') clips.push(up.className || up.localName);
        if (up.localName === 'app-home-module-bar') break;
      }
      return clips;
    }),
  ).toEqual([]);
  held = await at(from.x + 12, from.y + 200);
  expect(Math.abs(held.box.y + held.box.height / 2 - bar.y - bar.height)).toBeLessThanOrEqual(1);
  await expectNoHorizontalScroll(page);

  // Over a neighbour it is the one on top, wherever it stops, and the neighbour gives its place.
  const next = await middle(page, 'app-home-module-bar [data-id="shopping"]');
  held = await at(next.x, from.y);
  expect(await order(page)).toEqual(['tv', 'shopping', 'training', 'videos', 'pc']);
  for (let x = from.x; x <= next.x + 80; x += 9) {
    held = await at(x, from.y);
    const hidden = await page.locator('app-home-module-bar li:not(.dragging) .icon').evaluateAll(
      (icons, { left, right }) =>
        icons.map((icon) => {
          const box = icon.getBoundingClientRect();
          return Math.max(0, Math.min(box.right, right) - Math.max(box.left, left)) / box.width;
        }),
      { left: held.box.x, right: held.box.x + held.box.width },
    );
    expect(Math.max(...hidden), `at ${Math.round(x - from.x)} px`).toBeLessThan(0.5);
  }
  const layers = await page.locator('app-home-module-bar .held').evaluate((element) => ({
    held: Number(getComputedStyle(element).zIndex),
    others: Array.from(document.querySelectorAll('.home *'))
      .filter((other) => !element.contains(other) && !other.closest('app-home-deck'))
      .map((other) => Number(getComputedStyle(other).zIndex) || 0),
  }));
  expect(layers.held).toBeGreaterThan(Math.max(...layers.others));
  await page.mouse.up();
});

test('on release the order is the one shown', async ({ page }) => {
  await openHome(page);
  const from = await hold(page, 'tv');
  const to = await middle(page, 'app-home-module-bar [data-id="shopping"]');
  await page.mouse.move(to.x, from.y - 30, { steps: 12 });
  await settle(page);
  const shown = await order(page);
  expect(shown).toEqual(['training', 'shopping', 'tv', 'videos', 'pc']);
  await page.mouse.up();
  await expect(page.locator(HELD)).toHaveCount(0);
  await settle(page);
  expect(await order(page)).toEqual(shown);
  await expect
    .poll(() => identity.preferences[OWNER_ID]?.home?.map((item) => item.id).slice(0, 3))
    .toEqual(['training', 'shopping', 'tv']);
  await expect(barIcon(page, 'tv').locator('.icon')).toHaveCSS('opacity', '1');
});

test('the released icon glides to its place, and lands at once with reduced motion', async ({
  page,
}) => {
  await openHome(page);
  const release = async () => {
    const from = await hold(page, 'training');
    await page.mouse.move(from.x + 20, from.y - 30, { steps: 4 });
    await afterFrames(page);
    // Looks at the frame after the release, before the glide can end.
    const gliding = page.evaluate(
      () =>
        new Promise<number>((done) =>
          document.addEventListener(
            'pointerup',
            () =>
              requestAnimationFrame(() =>
                requestAnimationFrame(() => done(document.querySelectorAll('.held').length)),
              ),
            { once: true },
          ),
        ),
    );
    await afterFrames(page, 1);
    await page.mouse.up();
    return gliding;
  };
  expect(await release()).toBe(1);
  await expect(page.locator(HELD)).toHaveCount(0);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await afterFrames(page);
  expect(await release()).toBe(0);
});

test('a cancelled drag returns to the order of before', async ({ page }, info) => {
  test.skip(info.project.name !== 's23-fe', 'the touches are sent by the protocol of Chromium');
  await openHome(page);
  const before = await order(page);
  const cdp = await page.context().newCDPSession(page);
  const from = await middle(page, 'app-home-module-bar [data-id="tv"]');
  const touch = (type: 'touchStart' | 'touchMove', x: number, y: number) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints: [{ x, y }] });
  await touch('touchStart', from.x, from.y);
  await expect(page.locator('app-home-module-bar .dragging')).toHaveCount(1);
  for (let step = 1; step <= 8; step++) await touch('touchMove', from.x + step * 15, from.y - step);
  await expect.poll(() => order(page)).not.toEqual(before);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
  await expect.poll(() => order(page)).toEqual(before);
  await expect(page.locator('app-home-module-bar .dragging')).toHaveCount(0);
  expect(identity.preferences[OWNER_ID]?.home ?? []).toEqual([]);
});

for (const size of [SIZES[0], SIZES[1], SIZES[3], SIZES[4]]) {
  test(`the loading drawing has the boxes of the page at ${size.width} x ${size.height}`, async ({
    context,
    page,
  }) => {
    await page.setViewportSize(size);
    await openHome(page);
    const source = (name: string) => readFileSync(resolve(process.cwd(), 'src', name), 'utf8');
    const drawing = await context.newPage();
    await drawing.setViewportSize(size);
    await drawing.setContent(
      source('index.html').replace('<script src="boot-skeleton.js" defer></script>', ''),
    );
    await drawing.addStyleTag({ content: source('styles.css') });
    await drawing.addStyleTag({ content: source('boot-skeleton.css') });
    await drawing.evaluate(() => {
      document.documentElement.setAttribute('data-boot', 'home');
      document.documentElement.setAttribute('data-boot-chosen', '');
    });
    for (const [bone, block] of [
      ['.bs-home-top', '.home-topbar'],
      ['.bs-home-hero', '.hero'],
      ['.bs-home-window', 'app-home-deck .window'],
      ['.bs-home-card:first-child', 'article.card.current'],
      ['.bs-home-card:nth-child(2)', '.slot:nth-child(2) article.card'],
      ['.bs-home-bar', 'app-home-module-bar .bar'],
      ['.bs-home-arrow', 'app-home-deck .arrow.next'],
      // The drawing does not know which card comes: it has the icon and the button of one without controls.
      ['.bs-home-card .bs-app', 'article.card.current[data-module="videos"] .ico'],
      ['.bs-home-open', 'article.card.current[data-module="videos"] .card-link'],
    ] as const) {
      if (bone === '.bs-home-card .bs-app') {
        await bringModule(page, 'videos');
        await settle(page);
      }
      const bones = drawing.locator(`#boot-skeleton ${bone}`);
      await expect(bones, bone).toHaveCount(1);
      const drawn = await bones.boundingBox();
      const real = await page.locator(block).boundingBox();
      expect(drawn === null, `${block}: only where the page shows it`).toBe(real === null);
      if (!drawn || !real) continue;
      const room = 4;
      expect(Math.abs(drawn.y - real.y), `${block}: top`).toBeLessThanOrEqual(room);
      expect(Math.abs(drawn.height - real.height), `${block}: height`).toBeLessThanOrEqual(room);
      if (bone === '.bs-home-top') continue; // Goes past the column on purpose, with its own padding.
      expect(Math.abs(drawn.x - real.x), `${block}: left`).toBeLessThanOrEqual(room);
      expect(Math.abs(drawn.width - real.width), `${block}: width`).toBeLessThanOrEqual(room);
    }
    await bringModule(page, 'tv');
    await settle(page);
    // The next card fades in the same way, or ends at the edge of the screen in both.
    const mask = (element: Element) => getComputedStyle(element).maskImage;
    expect(await drawing.locator('#boot-skeleton .bs-home-window').evaluate(mask)).toBe(
      await page.locator('app-home-deck .window').evaluate(mask),
    );
    await drawing.close();
  });
}
