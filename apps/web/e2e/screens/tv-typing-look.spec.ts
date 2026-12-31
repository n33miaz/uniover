import { Page } from '@playwright/test';
import { mockIdentityApi } from '../auth/identity-mock';
import { expect, test } from '../fixtures';
import { emitSse, installFakeEventSource, mockTvApi, waitForTvStream } from '../tv/tv-mock';
import { expectNoA11yViolations } from './screen-helpers';

test.use({ serviceWorkers: 'block', reducedMotion: 'reduce' });

async function openKeyboard(page: Page) {
  const identity = await mockIdentityApi(page.context());
  identity.loggedIn = true;
  const tv = await mockTvApi(page.context(), identity);
  await installFakeEventSource(page);
  await page.goto('/tv');
  await waitForTvStream(page, tv);
  await emitSse(page, 'tv.state', tv.state);
  await emitSse(page, 'tv.shortcuts', tv.shortcuts);
  await expect(page.getByRole('button', { name: 'Voltar', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: 'Teclado', exact: true }).click();
  const bar = page.getByRole('dialog', { name: 'Teclado' });
  return { tv, bar, field: bar.getByRole('textbox') };
}

const closedField = {
  status: 502,
  kind: 'command-failed',
  extra: { agentError: 'text_field_closed' },
} as const;

test('shows the reason only while delivery needs attention', async ({ page }) => {
  const { tv, bar, field } = await openKeyboard(page);
  // Playwright also considers the one-pixel live region visible.
  const status = bar.getByRole('status');
  const visibleHeight = async () => (await status.boundingBox())?.height ?? 0;
  const state = bar.locator('.field');
  expect(await visibleHeight()).toBeLessThan(2);
  let resume!: () => void;
  const hold = new Promise<void>((resolve) => (resume = resolve));
  await page.context().route('**/text', async (route) => {
    await hold;
    await route.fallback();
  }, { times: 1 });
  try {
    await field.fill('Mapa lunar');
    await expect(state).toHaveAttribute('data-state', 'busy');
    expect(await visibleHeight()).toBeLessThan(2);
  } finally {
    resume();
  }
  await expect(state).toHaveAttribute('data-state', 'sent');
  expect(await visibleHeight()).toBeLessThan(2);
  tv.commandFailure = closedField;
  await field.fill('Mar de nuvens');
  await expect(state).toHaveAttribute('data-state', 'trouble');
  await expect(status).toHaveText('Abra um campo de texto na TV.');
  await expect.poll(visibleHeight).toBeGreaterThan(10);
  tv.commandFailure = null;
  await expect(state).toHaveAttribute('data-state', 'sent', { timeout: 10_000 });
  expect(await visibleHeight()).toBeLessThan(2);
});

test('distinguishes clearing the field from finishing by their visible content', async ({ page }) => {
  const { bar, field } = await openKeyboard(page);
  await field.fill('Mapa lunar');
  const clear = bar.getByRole('button', { name: 'Limpar', exact: true });
  await expect(clear.locator('svg')).toBeVisible();
  const done = bar.getByRole('button', { name: /Pronto/i });
  await expect(done).toHaveText('Pronto');
  await expect(done.locator('svg')).toHaveCount(0);
  await clear.click();
  await expect(field).toHaveValue('');
  await expect(field).toBeFocused();
  await done.click();
  await expect(bar).toHaveCount(0);
});

test('keeps the reason on one line with a wider font at 320px', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 664 });
  const { tv, bar, field } = await openKeyboard(page);
  // A fallback font cannot be chosen here: the extra spacing stands for its wider letters.
  // Set through the CSSOM: the content security policy refuses an added style sheet.
  await bar.getByRole('status').evaluate((el) => (el.style.letterSpacing = '0.125em'));
  tv.commandFailure = closedField;
  await field.fill('Mapa lunar');
  await expect(bar.locator('.field')).toHaveAttribute('data-state', 'trouble');
  const status = bar.getByRole('status');
  const lines = await status.evaluate((el) =>
    el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight),
  );
  expect(lines).toBeCloseTo(1, 1);
  const reason = (await status.boundingBox())!;
  const input = (await field.boundingBox())!;
  const done = (await bar.getByRole('button', { name: /Pronto/i }).boundingBox())!;
  expect(reason.y).toBeGreaterThanOrEqual(Math.max(input.y + input.height, done.y + done.height));
});

for (const [width, height] of [[320, 664], [390, 844], [1280, 800], [844, 390]]) {
  test(`keeps touch targets clear of the remote at ${width}x${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    const { tv, bar, field } = await openKeyboard(page);
    tv.commandFailure = closedField;
    await field.fill('Mapa lunar');
    await expect(bar.locator('.field')).toHaveAttribute('data-state', 'trouble');
    for (const control of [field, ...(await bar.getByRole('button').all())]) {
      const box = (await control.boundingBox())!;
      expect(box.width).toBeGreaterThanOrEqual(44);
      expect(box.height).toBeGreaterThanOrEqual(44);
    }
    const fontSize = await field.evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
    expect(fontSize).toBeGreaterThanOrEqual(16);
    const lines = await bar.getByRole('status').evaluate((el) =>
      el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight),
    );
    expect(lines).toBeCloseTo(1, 1);
    const bounds = (await bar.boundingBox())!;
    expect(bounds.x).toBeGreaterThanOrEqual(0);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(width);
    const covered = await page.locator('app-tv-control button, app-tv-control .pager').evaluateAll(
      (keys, bar) => keys.filter((key) => {
        const r = key.getBoundingClientRect();
        return r.width && r.height &&
          r.left < bar.x + bar.width && r.right > bar.x &&
          r.top < bar.y + bar.height && r.bottom > bar.y;
      }).map((key) => key.getAttribute('aria-label')),
      bounds,
    );
    expect(covered).toEqual([]);
  });
}

for (const colorScheme of ['light', 'dark'] as const) {
  test(`exposes accessible controls and feedback in ${colorScheme} mode`, async ({ page }) => {
    await page.emulateMedia({ colorScheme });
    const { tv, bar, field } = await openKeyboard(page);
    await expect(page.locator('html')).toHaveAttribute('data-theme', colorScheme);
    tv.commandFailure = closedField;
    await field.fill('Mapa lunar');
    await expect(bar.locator('.field')).toHaveAttribute('data-state', 'trouble');
    await expectNoA11yViolations(page);
  });
}
