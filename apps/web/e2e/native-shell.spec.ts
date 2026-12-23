import { Page } from '@playwright/test';
import { IdentityMock, mockIdentityApi } from './auth/identity-mock';
import { expect, test } from './fixtures';
import { mockPcApi } from './pc/pc-mock';
import { mockTrainingApi } from './training/support/training-server';
import { installFakeEventSource, mockTvApi } from './tv/tv-mock';

const SHELL_UA =
  'Mozilla/5.0 (Linux; Android 14; SM-S711B; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/126.0.0.0 Mobile Safari/537.36 UniOverApp/1.0.0';

// The hint stays enabled: its absence is what is being proved.
test.use({ serviceWorkers: 'block', installHintSilenced: false, userAgent: SHELL_UA });

// The sheet opens by itself about 3 s after the screen is ready.
const AFTER_DELAY_MS = 3600;

let identity: IdentityMock;

test.beforeEach(async ({ context, page }) => {
  test.skip(test.info().project.name !== 's23-fe', 'the app shell is an Android WebView');
  await page.clock.install();
  identity = await mockIdentityApi(context);
  identity.role = 'owner';
  identity.loggedIn = true;
  await mockTvApi(context, identity);
  await mockPcApi(context, identity);
  await mockTrainingApi(context);
  await installFakeEventSource(page);
});

/** The browser's install request, fired until the app keeps it (it calls `preventDefault`). */
async function simulateInstallPrompt(page: Page) {
  await page.addInitScript(() => {
    const timer = setInterval(() => {
      const event = new Event('beforeinstallprompt', { cancelable: true });
      Object.assign(event, { prompt: async () => undefined });
      if (!window.dispatchEvent(event)) clearInterval(timer);
    }, 150);
    setTimeout(() => clearInterval(timer), 20_000);
  });
}

const sheetOf = (page: Page) => page.getByRole('dialog', { name: 'Atalho na Tela de Início' });

for (const route of ['/', '/tv/', '/pc/', '/treino/']) {
  test(`${route} offers no installation inside the app shell`, async ({ page }) => {
    await simulateInstallPrompt(page);
    await page.goto(route);
    await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
    await page.clock.fastForward(AFTER_DELAY_MS);
    await expect(sheetOf(page)).toHaveCount(0);
  });
}

test('the appearance page has the standalone layout: no install row', async ({ page }) => {
  await simulateInstallPrompt(page);
  await page.goto('/ajustes/aparencia');
  await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
  await page.clock.fastForward(AFTER_DELAY_MS);
  await expect(page.getByRole('button', { name: /^Adicionar à Tela de Início/ })).toHaveCount(0);
});
