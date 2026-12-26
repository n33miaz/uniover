import { join } from 'node:path';
import { Page } from '@playwright/test';
import { IdentityMock, mockIdentityApi } from '../auth/identity-mock';
import { expect, expectNoHorizontalScroll, screenshot, test } from '../fixtures';
import { expectNoA11yViolations, settle, smallTargets } from '../screens/screen-helpers';
import { installFakeEventSource, mockTvApi } from '../tv/tv-mock';
import { PcMock, READY, mockPcApi } from './pc-mock';

// A API é simulada pelas rotas do Playwright, que não enxergam o que passa pelo service worker.
test.use({ serviceWorkers: 'block' });

const SHOTS = process.env['PC_SHOTS'] ?? 'test-results';

let identity: IdentityMock;
let pc: PcMock;

test.beforeEach(async ({ context, page }) => {
  identity = await mockIdentityApi(context);
  identity.loggedIn = true;
  pc = await mockPcApi(context, identity);
  await mockTvApi(context, identity);
  await installFakeEventSource(page);
  pc.status = {
    ...READY,
    apps: [...READY.apps],
    name: 'PC de Teste',
    capabilities: ['pc.power.v2', 'pc.power.cancel.v1', 'pc.power.schedule.v1'],
  };
});

async function openPowerSheet(page: Page) {
  await page.locator('button.circle.power').click();
  const sheet = page.getByRole('dialog', { name: 'Energia do PC' });
  await expect(sheet).toBeVisible();
  return sheet;
}

async function openPc(page: Page) {
  await page.goto('/pc');
  await expect(page.getByRole('status').filter({ hasText: 'Conectado' })).toBeVisible();
}

for (const [width, height] of [
  [360, 740],
  [390, 664],
] as const) {
  for (const colorScheme of ['light', 'dark'] as const) {
    test(`agenda, fecha, reabre e cancela (${width}x${height}, ${colorScheme})`, async ({
      page,
    }, info) => {
      const shot = (name: string) =>
        join(
          SHOTS,
          `pc-agendar-${name}-${info.project.name}-${width}x${height}-${colorScheme}.png`,
        );
      await page.setViewportSize({ width, height });
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
      await openPc(page);
      let sheet = await openPowerSheet(page);

      await sheet.getByRole('button', { name: 'Agendar Desligamento' }).click();
      await sheet.getByRole('button', { name: '1 h', exact: true }).click();
      await settle(page);
      await expectNoHorizontalScroll(page);
      expect(await smallTargets(page)).toEqual([]);
      await expectNoA11yViolations(page);
      await screenshot(page, shot('tempos'));

      await sheet.getByRole('button', { name: /^Agendar para \d{2}:\d{2}$/ }).click();
      const question = page.getByRole('dialog', {
        name: /^Desligar PC de Teste às \d{2}:\d{2}\?$/,
      });
      await expect(question).toBeVisible();
      expect(pc.sent('/power')).toEqual([]);
      await settle(page);
      await screenshot(page, shot('confirmar'));
      await question.getByRole('button', { name: 'Agendar', exact: true }).click();
      await expect(question).toHaveCount(0);
      await expect(sheet.getByText(/^Desliga às /)).toBeVisible();
      const [sent] = pc.sent('/power');
      expect(sent).toMatchObject({ action: 'SHUTDOWN', confirm: true });
      expect(Number(sent?.['delaySeconds'])).toBeGreaterThan(3000);
      expect(Number(sent?.['delaySeconds'])).toBeLessThanOrEqual(3600);

      await page.keyboard.press('Escape');
      await expect(sheet).toHaveCount(0);
      sheet = await openPowerSheet(page);
      await sheet.getByRole('button', { name: 'Agendar Desligamento' }).click();
      await expect(sheet.getByText(/^Desliga às /)).toBeVisible();
      await expect(sheet.getByText('em 1 h', { exact: true })).toBeVisible();
      await settle(page);
      expect(await smallTargets(page)).toEqual([]);
      await expectNoA11yViolations(page);
      await screenshot(page, shot('valendo'));

      await sheet.getByRole('button', { name: 'Cancelar agendamento' }).click();
      await expect(sheet.getByText(/^Desliga às /)).toHaveCount(0);
      expect(pc.sent('/power').at(-1)).toEqual({
        action: 'CANCEL_SHUTDOWN',
        countdownId: '0192f1e4-7b3a-7c2e-9d11-5a4b6c7d8e10',
      });
    });
  }
}

test('um PC sem a capacidade não mostra a linha', async ({ page }) => {
  pc.status.capabilities = ['pc.power.v2', 'pc.power.cancel.v1'];
  await openPc(page);
  const sheet = await openPowerSheet(page);
  await expect(sheet.getByRole('button', { name: 'Desligar', exact: true })).toBeVisible();
  await expect(sheet.getByRole('button', { name: 'Agendar Desligamento' })).toHaveCount(0);
});
