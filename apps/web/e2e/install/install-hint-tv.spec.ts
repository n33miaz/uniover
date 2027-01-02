import { Page } from '@playwright/test';
import { expect, expectNoHorizontalScroll, screenshot, test } from '../fixtures';
import {
  AFTER_DELAY_MS,
  SHOTS,
  expectNoA11yViolationsInSheet,
  expectSheetClosed,
  expectTargets44Of,
  projectDefaultEnvironment,
  setupInstallHint,
  settleAnimations,
  settleTv,
  sheetOf,
  showTv,
  signInAsGuest,
  simulateStandalone,
  useScheme,
} from './install-hint.support';

setupInstallHint();

/** Tudo o que se pode tocar na tela fora de diálogos: o que a dica NÃO pode aumentar. */
function permanentControls(page: Page): Promise<number> {
  return page.evaluate(
    () =>
      Array.from(
        document.querySelectorAll('button, a[href], input, select, textarea, [tabindex]'),
      ).filter((element) => !element.closest('dialog')).length,
  );
}

test.describe('no ambiente de fábrica do projeto', () => {
  test('a convidada vê a folha uma vez no controle, e o controle não ganha nenhum elemento permanente', async ({
    page,
    context,
  }, info) => {
    await projectDefaultEnvironment(page, info.project.name);
    await signInAsGuest();
    await showTv(page);

    // Sem a folha (antes do prazo) e com ela dispensada, o controle é o mesmo da tela instalada.
    const sheet = sheetOf(page);
    await expect(sheet).toBeVisible({ timeout: 10_000 });
    await expect(page.getByRole('heading', { level: 1, name: 'TV' })).toBeVisible();
    await expectNoHorizontalScroll(page);
    // O que a convidada vê ao abrir o controle pela primeira vez.
    await settleAnimations(page);
    for (const scheme of ['light', 'dark'] as const) {
      await useScheme(page, scheme);
      await expectNoA11yViolationsInSheet(page);
      await screenshot(page, `${SHOTS}/auto-guest-tv-${scheme}-${info.project.name}.png`);
    }
    await useScheme(page, 'light');
    await sheet.getByRole('button', { name: 'Agora Não' }).click();
    await expectSheetClosed(page);
    const withHint = await permanentControls(page);

    // Recarregar o controle não traz a folha de volta (a conferência espera mais que o prazo dela).
    await page.reload();
    await settleTv(page);
    await page.clock.fastForward(AFTER_DELAY_MS);
    await expectSheetClosed(page);
    expect(await permanentControls(page)).toBe(withHint);

    const installed = await context.newPage();
    await simulateStandalone(installed);
    await showTv(installed);
    await installed.clock.fastForward(AFTER_DELAY_MS);
    await expect(sheetOf(installed)).toHaveCount(0);
    expect(withHint).toBe(await permanentControls(installed));
    await installed.close();

    // O endereço do manifest (`/tv/`, com barra) cai no controle, e a convidada não vai a lugar nenhum além dele.
    await page.goto('/tv/');
    await expect(page.getByRole('heading', { level: 1, name: 'TV' })).toBeVisible();
    await expect(page).toHaveURL(/\/tv\/?$/);
    // Onde o app para de fato (o roteador pode tirar a barra final): relevante para o escopo `/tv/` do manifest.
    console.log(`[${info.project.name}] goto('/tv/') terminou em ${new URL(page.url()).pathname}`);
  });

  test('em Personalizar há uma linha que abre a folha por cima, sem fechar Personalizar, e o foco volta a ela', async ({
    page,
  }, info) => {
    await projectDefaultEnvironment(page, info.project.name);
    await signInAsGuest();
    await showTv(page);
    await expect(sheetOf(page)).toBeVisible({ timeout: 10_000 });
    await sheetOf(page).getByRole('button', { name: 'Agora Não' }).click();
    await expectSheetClosed(page);

    await page
      .locator('header.head')
      .getByRole('button', { name: /, personalizar$/ })
      .click();
    const customize = page.getByRole('dialog', { name: 'Personalizar' });
    await expect(customize).toBeVisible();
    const row = customize.getByRole('button', { name: /^Adicionar à Tela de Início/ });
    await expect(row).toBeVisible();
    await expect(customize.locator('app-install-hint-row')).toHaveCount(1);
    await row.evaluate((element) => element.scrollIntoView({ block: 'center' }));
    await expectTargets44Of(row);
    await settleAnimations(page);
    for (const scheme of ['light', 'dark'] as const) {
      await useScheme(page, scheme);
      await screenshot(page, `${SHOTS}/personalizar-row-${scheme}-${info.project.name}.png`);
    }
    await useScheme(page, 'light');

    await row.click();
    const sheet = sheetOf(page);
    await expect(sheet).toBeVisible();
    await expect(sheet.getByRole('button')).toContainText(['Fechar']);
    await page.keyboard.press('Escape');
    await expectSheetClosed(page);

    // Personalizar continua aberta e usável, e o foco voltou para dentro dela.
    await expect(customize).toBeVisible();
    await expect
      .poll(() =>
        page.evaluate(
          () => document.activeElement?.closest('dialog')?.getAttribute('aria-labelledby') ?? null,
        ),
      )
      .toBe('tv-custom-title');
    // Personalizar segue usável depois da folha automática (o apelido não mora mais aqui: uma escolha visual serve).
    await customize.getByRole('button', { name: 'Grande', exact: true }).click();
    await expect(customize.getByRole('button', { name: 'Grande', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await customize.getByRole('button', { name: 'Concluir' }).click();
    await expect(customize).toHaveCount(0);
  });

  test('com Personalizar aberta a folha automática espera, e abre depois que ela fecha', async ({
    page,
  }, info) => {
    await projectDefaultEnvironment(page, info.project.name);
    await signInAsGuest();
    await showTv(page);
    await page
      .locator('header.head')
      .getByRole('button', { name: /, personalizar$/ })
      .click();
    const customize = page.getByRole('dialog', { name: 'Personalizar' });
    await expect(customize).toBeVisible();

    await page.clock.fastForward(AFTER_DELAY_MS);
    await expectSheetClosed(page);
    await expect(customize).toBeVisible();

    await customize.getByRole('button', { name: 'Concluir' }).click();
    await expect(customize).toHaveCount(0);
    await expect(sheetOf(page)).toBeVisible({ timeout: 10_000 });
  });
});
