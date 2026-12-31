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

/** O relógio da linha: o centro e o ângulo (sentido horário, 12 h = 0) de cada ponteiro, e o que está em movimento. */
const readClock = (page: Page) =>
  page.locator('.schedule-toggle app-schedule-clock').evaluate((clock) => {
    const box = clock.querySelector('svg')!.getBoundingClientRect();
    const hand = (name: string) => {
      const matrix = clock.querySelector<SVGGraphicsElement>(name)!.getScreenCTM()!;
      const pivot = new DOMPoint(12, 12).matrixTransform(matrix);
      return {
        angle: (Math.round((Math.atan2(matrix.b, matrix.a) * 180) / Math.PI) + 360) % 360,
        offCentre: Math.hypot(
          pivot.x - (box.x + box.width / 2),
          pivot.y - (box.y + box.height / 2),
        ),
      };
    };
    return {
      size: [box.width, box.height],
      hour: hand('.hour-hand'),
      minute: hand('.minute-hand'),
      dial: Number(getComputedStyle(clock.querySelector('.dial')!).opacity),
      moving: clock.getAnimations({ subtree: true }).length,
    };
  });

/** Guarda, a cada quadro, onde o relógio está e quantas animações ele tem, até `stop`. */
async function recordClock(page: Page) {
  await page.locator('.schedule-toggle app-schedule-clock').evaluate((clock) => {
    const log = { off: 0, moved: 0, out: 0, stop: false };
    (window as unknown as { __clock: typeof log }).__clock = log;
    const tick = () => {
      const box = clock.querySelector('svg')!.getBoundingClientRect();
      const [hour, minute] = ['.hour-hand', '.minute-hand'].map((name) => {
        const matrix = clock.querySelector<SVGGraphicsElement>(name)!.getScreenCTM()!;
        const pivot = new DOMPoint(12, 12).matrixTransform(matrix);
        log.off = Math.max(
          log.off,
          Math.hypot(pivot.x - (box.x + box.width / 2), pivot.y - (box.y + box.height / 2)),
        );
        return (Math.atan2(matrix.b, matrix.a) * 180) / Math.PI;
      });
      // O dos minutos anda 12 vezes o das horas, que parte das 3:00.
      const gap = ((((minute - (hour - 90) * 12) % 360) + 540) % 360) - 180;
      log.out = Math.max(log.out, Math.abs(gap));
      log.moved = Math.max(log.moved, clock.getAnimations({ subtree: true }).length);
      if (!log.stop) requestAnimationFrame(tick);
    };
    tick();
  });
  return () =>
    page.evaluate(() => {
      const log = (window as unknown as { __clock: { stop: boolean } }).__clock;
      log.stop = true;
      return log as unknown as { off: number; moved: number; out: number };
    });
}

for (const reducedMotion of ['no-preference', 'reduce'] as const) {
  test(`o relógio da linha acompanha abrir, agendar e cancelar (${reducedMotion})`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion });
    await openPc(page);
    const sheet = await openPowerSheet(page);
    await settle(page);
    const at = (hour: number, minute: number, dial: number) =>
      expect
        .poll(async () => {
          const now = await readClock(page);
          return [now.hour.angle, now.minute.angle, now.dial, now.moving];
        })
        .toEqual([hour, minute, dial, 0]);

    await at(90, 0, 0);
    expect((await readClock(page)).size).toEqual([24, 24]);
    const stop = await recordClock(page);

    await sheet.getByRole('button', { name: 'Agendar Desligamento' }).click();
    await at(105, 180, 0);

    await sheet.getByRole('button', { name: '1 h', exact: true }).click();
    await sheet.getByRole('button', { name: /^Agendar para / }).click();
    await page
      .getByRole('dialog', { name: /^Desligar PC de Teste/ })
      .getByRole('button', { name: 'Agendar', exact: true })
      .click();
    await at(120, 0, 0.22);

    await sheet.getByRole('button', { name: 'Cancelar agendamento' }).click();
    await at(105, 180, 0);

    const seen = await stop();
    expect(seen.off).toBeLessThan(0.1);
    expect(seen.out).toBeLessThan(2);
    if (reducedMotion === 'reduce') expect(seen.moved).toBe(0);
    else expect(seen.moved).toBeGreaterThan(0);
  });
}

test('um PC sem a capacidade não mostra a linha', async ({ page }) => {
  pc.status.capabilities = ['pc.power.v2', 'pc.power.cancel.v1'];
  await openPc(page);
  const sheet = await openPowerSheet(page);
  await expect(sheet.getByRole('button', { name: 'Desligar', exact: true })).toBeVisible();
  await expect(sheet.getByRole('button', { name: 'Agendar Desligamento' })).toHaveCount(0);
});
