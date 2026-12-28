import { join } from 'node:path';
import { Page } from '@playwright/test';
import { mockIdentityApi } from '../auth/identity-mock';
import { expect, expectNoHorizontalScroll, screenshot, test } from '../fixtures';
import { expectNoA11yViolations, settle, smallTargets } from '../screens/screen-helpers';
import { installFakeEventSource, mockTvApi } from '../tv/tv-mock';
import { PcMock, READY, mockPcApi } from './pc-mock';
import { openPc } from './pc-open';

// A API é simulada pelas rotas do Playwright, que não enxergam o que passa pelo service worker.
test.use({ serviceWorkers: 'block' });

/** Onde vão os prints (quem roda o teste aponta uma pasta); sem a variável, ficam em `test-results`. */
const SHOTS = process.env['PC_SHOTS'] ?? 'test-results';

let pc: PcMock;

test.beforeEach(async ({ context, page }) => {
  const identity = await mockIdentityApi(context);
  identity.loggedIn = true;
  pc = await mockPcApi(context, identity);
  await mockTvApi(context, identity);
  await installFakeEventSource(page);
});

test.describe('Energia', () => {
  const power = (page: Page) => page.getByRole('dialog', { name: 'Energia do PC' });
  const openMore = async (page: Page) => {
    await power(page).getByRole('button', { name: 'Mais opções' }).click();
    await settle(page);
  };

  test('bloquear vale na hora, sem pergunta', async ({ page }) => {
    await openPc(page, '/pc/energia');
    await openMore(page);
    await page.getByRole('button', { name: 'Bloquear' }).click();
    await expect.poll(() => pc.sent('/power')).toEqual([{ action: 'LOCK' }]);
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });

  test('com um PC que cancela a contagem, desligar vale no primeiro toque e a mesma linha o cancela', async ({
    page,
  }) => {
    pc.status = { ...READY, capabilities: ['pc.power.v2', 'pc.power.cancel.v1'] };
    await openPc(page, '/pc/energia');
    await page.getByRole('button', { name: 'Desligar', exact: true }).click();
    const cancel = power(page).getByRole('button', { name: /^Cancelar desligamento/ });
    await expect(cancel).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(1);
    expect(pc.sent('/power')).toMatchObject([{ action: 'SHUTDOWN', confirm: true }]);
    await cancel.click();
    await expect(page.getByRole('button', { name: 'Desligar', exact: true })).toBeVisible();
    expect(pc.sent('/power').map((body) => body['action'])).toEqual([
      'SHUTDOWN',
      'CANCEL_SHUTDOWN',
    ]);
  });

  test('num agente antigo, desligar pede confirmação, só envia depois dela e oferece cancelar a contagem', async ({
    page,
  }) => {
    await openPc(page, '/pc/energia');
    await page.getByRole('button', { name: 'Desligar', exact: true }).click();
    const sheet = page.getByRole('dialog', { name: 'Desligar o PC?' });
    await expect(sheet).toBeVisible();
    expect(pc.sent('/power')).toEqual([]);

    await sheet.getByRole('button', { name: 'Cancelar', exact: true }).click();
    await expect(sheet).toHaveCount(0);
    expect(pc.sent('/power')).toEqual([]);

    await page.getByRole('button', { name: 'Desligar', exact: true }).click();
    await page
      .getByRole('dialog', { name: 'Desligar o PC?' })
      .getByRole('button', { name: 'Desligar', exact: true })
      .click();
    await expect.poll(() => pc.sent('/power')).toEqual([{ action: 'SHUTDOWN', confirm: true }]);
    await expect(sheet).toHaveCount(0);

    await page.getByRole('button', { name: /^Cancelar desligamento/ }).click();
    await expect
      .poll(() => pc.sent('/power').map((body) => body['action']))
      .toEqual(['SHUTDOWN', 'CANCEL_SHUTDOWN']);
    await expect(page.getByRole('button', { name: /^Cancelar desligamento/ })).toHaveCount(0);
  });

  test('suspender também pede confirmação', async ({ page }) => {
    await openPc(page, '/pc/energia');
    await page.getByRole('button', { name: 'Suspender', exact: true }).click();
    const sheet = page.getByRole('dialog', { name: 'Suspender o PC?' });
    await expect(sheet).toBeVisible();
    await sheet.getByRole('button', { name: 'Suspender', exact: true }).click();
    await expect.poll(() => pc.sent('/power')).toEqual([{ action: 'SLEEP', confirm: true }]);
  });

  test('sem a capacidade nova, a tela só mostra as três ações de antes', async ({ page }) => {
    await openPc(page, '/pc/energia');
    await expect(page.locator('.opt-title')).toHaveText([
      'Desligar',
      'Suspender',
      'Mais opções',
      'Bloquear',
    ]);
  });

  test.describe('com um PC que reinicia, hiberna e encerra a sessão', () => {
    test.beforeEach(() => {
      pc.status = {
        ...READY,
        apps: [...READY.apps],
        capabilities: ['pc.power.v2', 'pc.power.hibernate.v1'],
      };
    });

    test('mostra as quatro ações novas e apagar o monitor vale na hora', async ({ page }, info) => {
      await openPc(page, '/pc/energia');
      await expect(page.locator('.opt-title')).toHaveText([
        'Desligar',
        'Suspender',
        'Mais opções',
        'Reiniciar',
        'Bloquear',
        'Desligar o Monitor',
        'Hibernar',
        'Encerrar Sessão',
      ]);
      await openMore(page);
      await screenshot(page, join(SHOTS, `pc-energia-${info.project.name}.png`));
      await page.getByRole('button', { name: 'Desligar o Monitor' }).click();
      await expect.poll(() => pc.sent('/power')).toEqual([{ action: 'MONITOR_OFF' }]);
      await expect(page.getByRole('dialog')).toHaveCount(0);
    });

    for (const [label, code, title] of [
      ['Hibernar', 'HIBERNATE', 'Hibernar o PC?'],
      ['Encerrar Sessão', 'LOGOFF', 'Encerrar a sessão do Windows?'],
    ] as const) {
      test(`${label} pede confirmação e só envia depois dela`, async ({ page }) => {
        await openPc(page, '/pc/energia');
        await openMore(page);
        await page.getByRole('button', { name: label, exact: true }).click();
        const sheet = page.getByRole('dialog', { name: title });
        await expect(sheet).toBeVisible();
        expect(pc.sent('/power')).toEqual([]);
        await sheet.getByRole('button', { name: 'Cancelar', exact: true }).click();
        expect(pc.sent('/power')).toEqual([]);
        await expect(page.locator('app-pc-confirm-sheet')).toHaveCount(0);

        await page.getByRole('button', { name: label, exact: true }).click();
        await page
          .getByRole('dialog', { name: title })
          .getByRole('button', { name: label, exact: true })
          .click();
        await expect.poll(() => pc.sent('/power')).toEqual([{ action: code, confirm: true }]);
        await expect(
          page.getByRole('button', { name: /^Cancelar (desligamento|reinício)/ }),
        ).toHaveCount(0);
      });
    }

    test('reiniciar pede confirmação e oferece cancelar a contagem', async ({ page }) => {
      await openPc(page, '/pc/energia');
      await openMore(page);
      await page.getByRole('button', { name: 'Reiniciar', exact: true }).click();
      const sheet = page.getByRole('dialog', { name: 'Reiniciar o PC?' });
      await expect(sheet).toBeVisible();
      expect(pc.sent('/power')).toEqual([]);
      await sheet.getByRole('button', { name: 'Reiniciar', exact: true }).click();
      await expect.poll(() => pc.sent('/power')).toEqual([{ action: 'RESTART', confirm: true }]);

      await page.getByRole('button', { name: /^Cancelar reinício/ }).click();
      await expect
        .poll(() => pc.sent('/power').map((body) => body['action']))
        .toEqual(['RESTART', 'CANCEL_SHUTDOWN']);
      await expect(page.getByRole('button', { name: /^Cancelar reinício/ })).toHaveCount(0);
    });

    test('a hibernação desligada no PC aparece dentro da folha', async ({ page }) => {
      await openPc(page, '/pc/energia');
      pc.commandFailure = {
        status: 502,
        kind: 'command-failed',
        extra: { agentError: 'hibernation_unavailable' },
      };
      await openMore(page);
      await page.getByRole('button', { name: 'Hibernar', exact: true }).click();
      const sheet = page.getByRole('dialog', { name: 'Hibernar o PC?' });
      await sheet.getByRole('button', { name: 'Hibernar', exact: true }).click();
      await expect(sheet.getByRole('alert')).toHaveText(
        'A hibernação está desligada neste PC. Use Suspender.',
      );
    });

    test('cabe na tela, tem alvos de 44 px e não tem falha de acessibilidade', async ({ page }) => {
      await openPc(page, '/pc/energia');
      await openMore(page);
      await expectNoHorizontalScroll(page);
      expect(await smallTargets(page)).toEqual([]);
      await expectNoA11yViolations(page);
    });
  });

  test('a falha do PC aparece dentro da folha, que continua aberta', async ({ page }) => {
    await openPc(page, '/pc/energia');
    pc.commandFailure = { status: 502, kind: 'command-failed', extra: { agentError: 'failed' } };
    await page.getByRole('button', { name: 'Desligar', exact: true }).click();
    const sheet = page.getByRole('dialog', { name: 'Desligar o PC?' });
    await sheet.getByRole('button', { name: 'Desligar', exact: true }).click();
    await expect(sheet.getByRole('alert')).toHaveText('O PC não executou o comando.');
    await expect(sheet).toBeVisible();
  });

  test('cabe na tela, a folha tem alvos de 44 px e não tem falha de acessibilidade', async ({
    page,
  }) => {
    await openPc(page, '/pc/energia');
    await expectNoHorizontalScroll(page);
    expect(await smallTargets(page)).toEqual([]);
    await expectNoA11yViolations(page);
    await page.getByRole('button', { name: 'Desligar', exact: true }).click();
    await expect(page.getByRole('dialog', { name: 'Desligar o PC?' })).toBeVisible();
    await settle(page);
    expect(await smallTargets(page)).toEqual([]);
    await expectNoA11yViolations(page);
  });
});
