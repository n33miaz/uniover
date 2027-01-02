import { Page } from '@playwright/test';
import { mockIdentityApi } from '../auth/identity-mock';
import { expect, test } from '../fixtures';
import {
  HOT_STATE,
  TvMock,
  emitSse,
  installFakeEventSource,
  mockTvApi,
  waitForTvStream,
} from './tv-mock';

// A API é simulada pelas rotas do Playwright, que não enxergam o que passa pelo service worker.
test.use({ serviceWorkers: 'block' });

const OFF = { ...HOT_STATE, power: 'off', volume: null, link: { version: 1, state: 'tv_off' } };

let tv: TvMock;

test.beforeEach(async ({ context, page }) => {
  const identity = await mockIdentityApi(context);
  identity.loggedIn = true;
  tv = await mockTvApi(context, identity);
  tv.state = OFF;
  await installFakeEventSource(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/tv');
  await waitForTvStream(page, tv);
  await emitSse(page, 'tv.state', OFF);
  await expect(line(page)).toContainText('TV desligada');
});

const line = (page: Page) => page.locator('.tv-notice.shown');
const turnOn = (page: Page) => line(page).getByRole('button', { name: 'Ligar a TV' });

test('abrir a tela não liga a TV; o toque pede uma vez, e a leitura seguinte a mostra ligada', async ({
  page,
}) => {
  await expect.poll(() => tv.count('/wake')).toBeGreaterThanOrEqual(1);
  expect(tv.count('/power/on')).toBe(0);
  const wakes = tv.count('/wake');

  let answer!: () => void;
  tv.powerOnGate = new Promise<void>((resolve) => (answer = resolve));
  await turnOn(page).click();
  await expect.poll(() => tv.count('/power/on')).toBe(1);
  // The notice gives its place to the power button, which takes no other tap.
  const power = page.getByRole('button', { name: 'Ligando a TV', exact: true });
  await expect(power.locator('.ui-spinner')).toBeVisible();
  await expect(page.locator('.ui-spinner')).toHaveCount(1);
  await expect(line(page)).toHaveCount(0);
  await power.dispatchEvent('click');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  tv.state = { ...HOT_STATE };
  answer();
  await expect(line(page)).toHaveCount(0);
  expect(tv.count('/power/on')).toBe(1);
  expect(tv.count('/wake')).toBe(wakes);
});

test('a TV fora da rede aparece ligando', async ({ page }) => {
  tv.powerOnOutcome = 'waking';
  await turnOn(page).click();
  await expect(
    page.getByRole('button', { name: 'Ligando a TV', exact: true }).locator('.ui-spinner'),
  ).toBeVisible();
  await expect(line(page)).toHaveCount(0);
});

test('a TV que não diz se ligou ganha uma frase na linha de aviso, sem cobrir o nome dela', async ({
  page,
}) => {
  tv.powerOnOutcome = 'uncertain';
  await turnOn(page).click();
  await expect(line(page)).toContainText('A TV não respondeu se está ligada.');
  const notice = (await line(page).boundingBox())!;
  const header = (await page.locator('header').first().boundingBox())!;
  expect(notice.y).toBeGreaterThanOrEqual(header.y + header.height - 1);
});
