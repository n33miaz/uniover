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
    capabilities: ['pc.power.v2', 'pc.power.hibernate.v1', 'pc.power.lid.v1'],
  };
});

async function openPowerSheet(page: Page) {
  await page.goto('/pc');
  await expect(page.getByRole('status').filter({ hasText: 'Conectado' })).toBeVisible();
  await page.locator('button.circle.power').click();
  const sheet = page.getByRole('dialog', { name: 'Energia do PC' });
  await sheet.getByRole('button', { name: 'Mais opções' }).click();
  await settle(page);
  return sheet;
}

for (const colorScheme of ['light', 'dark'] as const) {
  test(`a escolha da tampa cabe em 360 px, mostra o que vale e troca na hora (${colorScheme})`, async ({
    page,
  }, info) => {
    await page.setViewportSize({ width: 360, height: 740 });
    await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
    const sheet = await openPowerSheet(page);
    const plugged = sheet.getByRole('radiogroup', { name: 'Ao Fechar a Tampa Na tomada' });
    const battery = sheet.getByRole('radiogroup', { name: 'Ao Fechar a Tampa Na bateria' });
    await expect(plugged.getByRole('radio', { name: 'Suspender' })).toBeChecked();
    await expect(battery.getByRole('radio', { name: 'Suspender' })).toBeChecked();

    await plugged.getByRole('radio', { name: 'Continuar Ligado' }).check();
    await expect.poll(() => pc.sent('/power/lid')).toEqual([{ ac: 'nothing' }]);
    await expect(plugged.getByRole('radio', { name: 'Continuar Ligado' })).toBeChecked();
    await expect(battery.getByRole('radio', { name: 'Suspender' })).toBeChecked();

    await settle(page);
    await expectNoHorizontalScroll(page);
    expect(await smallTargets(page)).toEqual([]);
    await expectNoA11yViolations(page);
    await screenshot(page, join(SHOTS, `pc-tampa-${info.project.name}-${colorScheme}.png`));

    pc.commandFailure = {
      status: 502,
      kind: 'agent-command-failed',
      extra: { agentError: 'lid_not_applied' },
    };
    await battery.getByRole('radio', { name: 'Hibernar' }).check({ force: true });
    await expect(sheet.getByRole('alert')).toHaveText('O Windows não aceitou esta escolha.');
    await expect(battery.getByRole('radio', { name: 'Suspender' })).toBeChecked();
    await screenshot(page, join(SHOTS, `pc-tampa-falha-${info.project.name}-${colorScheme}.png`));
  });
}

test('sem tampa a escolha não existe', async ({ page }) => {
  pc.status.capabilities = ['pc.power.v2', 'pc.power.hibernate.v1'];
  const sheet = await openPowerSheet(page);
  await expect(sheet.getByRole('button', { name: 'Hibernar' })).toBeVisible();
  await expect(sheet.getByText('Ao Fechar a Tampa')).toHaveCount(0);
  expect(pc.requests.filter((request) => request.path === '/power/lid')).toEqual([]);
});
