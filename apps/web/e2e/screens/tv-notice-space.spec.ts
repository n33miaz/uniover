import { Page } from '@playwright/test';
import { IdentityMock, mockIdentityApi } from '../auth/identity-mock';
import { expect, test } from '../fixtures';
import {
  HOT_STATE,
  MockTv,
  TvMock,
  emitSse,
  installFakeEventSource,
  mockTvApi,
  waitForTvStream,
} from '../tv/tv-mock';

test.use({ serviceWorkers: 'block' });

let tv: TvMock;
let identity: IdentityMock;

test.beforeEach(async ({ context, page }) => {
  identity = await mockIdentityApi(context);
  identity.loggedIn = true;
  tv = await mockTvApi(context, identity);
  await installFakeEventSource(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
});

async function openTv(page: Page) {
  await page.goto('/tv');
  await waitForTvStream(page, tv);
  await emitSse(page, 'tv.state', HOT_STATE);
  await emitSse(page, 'tv.shortcuts', tv.shortcuts);
  await expect(page.locator('.shortcuts .shortcut').first()).toBeVisible();
}

const viewports = [
  { width: 320, height: 664, landscape: false },
  { width: 390, height: 664, landscape: false },
  { width: 390, height: 844, landscape: false },
  { width: 1280, height: 800, landscape: true },
  { width: 844, height: 390, landscape: true },
] as const;

for (const viewport of viewports) {
  test(`every in-page notice has at least 8 px above it at ${viewport.width}x${viewport.height}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await openTv(page);
    const keys = page.locator('app-tv-bottom-keys .keyboard');
    const keysBefore = await keys.boundingBox();
    const cases = [
      { label: 'Use o Controle da TV', state: { wakeHints: ['replug'] }, button: true },
      { label: 'Ligando', state: { connection: 'waking' as const }, button: false },
    ];

    for (const item of cases) {
      await emitSse(page, 'tv.state', { ...HOT_STATE, ...item.state });
      const notice = page.locator('.tv-notice.shown');
      await expect(notice.locator('.label')).toHaveText(item.label);
      const distance = await page.evaluate(() => {
        const head = document.querySelector('.head')!.getBoundingClientRect();
        const line = document.querySelector('.tv-notice.shown')!.getBoundingClientRect();
        return line.top - head.bottom;
      });
      expect(distance, item.label).toBeGreaterThanOrEqual(8);
      const keysAfter = await keys.boundingBox();
      const control = await page.locator('.shortcuts .shortcut').first().boundingBox();
      const noticeBox = await notice.boundingBox();
      expect(noticeBox!.y + noticeBox!.height, item.label).toBeLessThanOrEqual(control!.y);
      if (!viewport.landscape) expect(keysAfter, item.label).toEqual(keysBefore);
      else expect(keysAfter!.y, item.label).toBeGreaterThan(keysBefore!.y);
      await expect(notice.getByRole('button')).toHaveCount(item.button ? 1 : 0);
      await emitSse(page, 'tv.state', HOT_STATE);
      await expect(notice).toHaveCount(0);
    }

    const base: MockTv = {
      id: '11111111-1111-4111-8111-111111111111',
      name: 'Casa',
      isDefault: true,
      agentSlug: 'pc-casa',
      kind: 'android',
      online: true,
      capabilities: ['tv.remote', 'tv.kind.android', 'tv.adb'],
    };
    const offline: MockTv = {
      ...base,
      id: '22222222-2222-4222-8222-222222222222',
      name: 'Raphael',
      isDefault: false,
      online: false,
      state: {
        ...HOT_STATE,
        power: 'off',
        volume: null,
        connection: 'offline',
        agentOnline: false,
        offlineSince: '2026-10-19T14:02:00Z',
      },
    };
    tv.tvs = [base, offline];
    await page.goto('/tv');
    await waitForTvStream(page, tv);
    await emitSse(page, 'tv.state', HOT_STATE);
    await emitSse(page, 'tv.shortcuts', tv.shortcuts);
    await expect(page.getByRole('heading', { level: 1, name: 'Casa' })).toBeVisible();
    const picker = page.locator('.head h1 button');
    await picker.click();
    const dialog = page.getByRole('dialog', { name: 'Escolher a TV' });
    const hiddenToggle = dialog.getByRole('button', { name: /Ocultas \(1\)/ });
    await hiddenToggle.click();
    await dialog.getByRole('button', { name: /Raphael/ }).click();
    const otherTvNotice = page.locator('.tv-notice.shown');
    await expect(otherTvNotice.locator('.label')).toHaveText('Outra TV Ligada');
    const otherTvDistance = await page.evaluate(() => {
      const head = document.querySelector('.head')!.getBoundingClientRect();
      const line = document.querySelector('.tv-notice.shown')!.getBoundingClientRect();
      return line.top - head.bottom;
    });
    expect(otherTvDistance, 'Outra TV Ligada').toBeGreaterThanOrEqual(8);
    const otherTvKeys = await keys.boundingBox();
    const otherTvControl = await page.locator('.shortcuts .shortcut').first().boundingBox();
    const otherTvBox = await otherTvNotice.boundingBox();
    expect(otherTvBox!.y + otherTvBox!.height, 'Outra TV Ligada').toBeLessThanOrEqual(
      otherTvControl!.y,
    );
    if (!viewport.landscape) expect(otherTvKeys, 'Outra TV Ligada').toEqual(keysBefore);
    else expect(otherTvKeys!.y, 'Outra TV Ligada').toBeGreaterThan(keysBefore!.y);
    await expect(otherTvNotice.getByRole('button')).toHaveCount(1);
  });
}
