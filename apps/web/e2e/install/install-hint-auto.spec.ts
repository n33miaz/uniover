import { Page } from '@playwright/test';
import { expect, expectNoHorizontalScroll, screenshot, test } from '../fixtures';
import {
  AFTER_DELAY_MS,
  SHOTS,
  expectNoA11yViolationsInSheet,
  expectNoSeriousViolations,
  expectSheetClosed,
  expectTargets44,
  identity,
  projectDefaultEnvironment,
  rowOf,
  setupInstallHint,
  settleAnimations,
  sheetOf,
  showHome,
  showTv,
  signInAsOwner,
  simulateStandalone,
  storedMemory,
  useScheme,
  wipeSiteData,
} from './install-hint.support';

setupInstallHint();

/** Simula o bug do WebKit: o PWA está instalado, mas o modo aparece como `fullscreen`. */
async function simulateIosFullscreenPwa(page: Page) {
  await page.addInitScript(() => {
    Object.defineProperty(Navigator.prototype, 'standalone', {
      get: () => false,
      configurable: true,
    });
    const original = window.matchMedia.bind(window);
    window.matchMedia = (query: string) =>
      query === '(display-mode: fullscreen)'
        ? ({ matches: true, media: query } as unknown as MediaQueryList)
        : original(query);
  });
}

test.describe('no ambiente de fábrica do projeto', () => {
  test('Android sem pedido nativo ainda orienta a instalação pelo menu', async ({ page }, info) => {
    test.skip(info.project.name !== 's23-fe');
    await signInAsOwner();
    await showHome(page);
    const sheet = sheetOf(page);
    await expect(sheet).toBeVisible({ timeout: 10_000 });
    await expect(sheet.getByRole('listitem')).toHaveCount(2);
    await expect(sheet).toContainText('Abra o menu do navegador');
    await expect(sheet).toContainText('Escolha instalar ou adicionar à tela inicial');
    await sheet.getByRole('button', { name: 'Agora Não' }).click();
    await page.goto('/ajustes/aparencia');
    await expect(rowOf(page)).toBeVisible();
  });

  test('o dono: a folha abre uma vez, uns 3 s depois da tela pronta, e "Agora Não" é lembrado', async ({
    page,
  }, info) => {
    const native = info.project.name === 's23-fe';
    await projectDefaultEnvironment(page, info.project.name);
    await signInAsOwner();
    await showHome(page);

    // Nunca durante o carregamento: logo depois da tela pronta ainda não há folha.
    await page.clock.fastForward(1000);
    await expectSheetClosed(page);

    const sheet = sheetOf(page);
    await page.clock.fastForward(AFTER_DELAY_MS - 1000);
    await expect(sheet).toBeVisible({ timeout: 10_000 });
    await expect(sheet.getByRole('heading', { level: 2 })).toHaveText('Atalho na Tela de Início');
    if (native) {
      await expect(sheet).toContainText('Instale o app do Android');
      await expect(sheet.getByRole('button', { name: 'Instalar o App' })).toBeFocused();
      await expect(sheet.getByRole('listitem')).toHaveCount(0);
    } else {
      await expect(sheet).toContainText('Não ocupa espaço no aparelho: é só um atalho');
      await expect(sheet.getByRole('listitem')).toHaveCount(3);
      await expect(sheet.getByRole('button').first()).toBeFocused();
      await expect(sheet.getByRole('button').first()).toHaveText('Agora Não');
    }
    await settleAnimations(page);
    await expectNoHorizontalScroll(page);
    await expectTargets44(page);
    // A primeira coisa que a pessoa vê: a folha que abriu sozinha (com "Agora Não" e "Não Mostrar de Novo").
    for (const scheme of ['light', 'dark'] as const) {
      await useScheme(page, scheme);
      await expectNoSeriousViolations(page);
      await expectNoA11yViolationsInSheet(page);
      await screenshot(page, `${SHOTS}/auto-owner-${scheme}-${info.project.name}.png`);
    }
    await useScheme(page, 'light');

    await sheet.getByRole('button', { name: 'Agora Não' }).click();
    await expectSheetClosed(page);
    expect(await storedMemory(page)).toEqual({ dismissedAt: expect.any(Number) });

    // Recarregar não mostra de novo (a conferência espera mais que o prazo da folha).
    await page.reload();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(/Bom dia|Boa tarde|Boa noite/);
    await page.clock.fastForward(AFTER_DELAY_MS);
    await expectSheetClosed(page);
  });

  test('Esc vale como "Agora Não"; "Não Mostrar de Novo" fica para sempre, e a linha de Ajustes ainda abre a folha', async ({
    page,
    browserName,
  }, info) => {
    await projectDefaultEnvironment(page, info.project.name);
    await signInAsOwner();
    await showHome(page);

    await expect(sheetOf(page)).toBeVisible({ timeout: 10_000 });
    await page.keyboard.press('Escape');
    await expectSheetClosed(page);
    expect(await storedMemory(page)).toEqual({ dismissedAt: expect.any(Number) });

    // O Safari apagou os dados do site (memória do aparelho e da sessão): a conta lembra o "Agora Não" e a folha não volta.
    await expect.poll(() => identity.installHintWrites).toBeGreaterThan(0);
    await wipeSiteData(page);
    await page.reload();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(/Bom dia|Boa tarde|Boa noite/);
    await page.clock.fastForward(AFTER_DELAY_MS);
    await expectSheetClosed(page);
    await expect.poll(() => storedMemory(page)).toEqual({ dismissedAt: expect.any(Number) });

    // Uma conta sem nenhuma resposta (e sem memória no aparelho): troca o "Agora Não" por "Não Mostrar de Novo".
    await wipeSiteData(page);
    for (const account of Object.keys(identity.installHints)) delete identity.installHints[account];
    await page.reload();
    await expect(sheetOf(page)).toBeVisible({ timeout: 10_000 });
    await sheetOf(page).getByRole('button', { name: 'Não Mostrar de Novo' }).click();
    await expectSheetClosed(page);
    // A folha que abre sozinha já gravou o "Agora Não" (ver `openAuto`); o "nunca" vem por cima.
    expect(await storedMemory(page)).toEqual({ dismissedAt: expect.any(Number), never: true });

    await page.reload();
    await page.clock.fastForward(AFTER_DELAY_MS);
    await expectSheetClosed(page);

    // A linha permanente continua lá e abre a folha (sem "Não Mostrar de Novo": a pessoa pediu para ver).
    await page.goto('/ajustes/aparencia');
    await expect(rowOf(page)).toBeVisible();
    await rowOf(page).click();
    const sheet = sheetOf(page);
    await expect(sheet).toBeVisible();
    // No Chromium (s23-fe) o modo é nativo: a folha traz também o app e o atalho.
    await expect(sheet.getByRole('button')).toHaveText(
      info.project.name === 's23-fe' ? ['Instalar o App', 'Criar um Atalho', 'Fechar'] : ['Fechar'],
    );
    await sheet.getByRole('button', { name: 'Fechar' }).click();
    await expectSheetClosed(page);
    // Fechar devolve o foco à linha que abriu a folha (o WebKit não foca botões ao clicar, então só se confere no Chromium).
    if (browserName === 'chromium') await expect(rowOf(page)).toBeFocused();
  });

  test('janela instalada confirma a raiz e ainda oferece o atalho próprio da TV', async ({
    page,
  }, info) => {
    await projectDefaultEnvironment(page, info.project.name);
    await simulateStandalone(page);
    await signInAsOwner();
    await page.goto('/?uniover_app=root&uniover_rev=2');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(/Bom dia|Boa tarde|Boa noite/);
    await page.clock.fastForward(AFTER_DELAY_MS);
    await expectSheetClosed(page);

    await page.goto('/ajustes/aparencia');
    await expect(page.getByRole('heading', { level: 1, name: 'Aparência' })).toBeVisible();
    await expect(rowOf(page)).toHaveCount(0);

    await showTv(page);
    await page
      .locator('header.head')
      .getByRole('button', { name: /, personalizar$/ })
      .click();
    const customize = page.getByRole('dialog', { name: 'Personalizar' });
    await expect(customize).toBeVisible();
    await expect(
      customize.getByRole('button', { name: /^Adicionar à Tela de Início/ }),
    ).toBeVisible();
  });

  test('no PWA iOS que o WebKit reporta como fullscreen, a dica não reaparece', async ({
    page,
  }, info) => {
    test.skip(info.project.name !== 'iphone-12', 'simulação do comportamento do WebKit no iPhone');
    await simulateIosFullscreenPwa(page);
    await signInAsOwner();
    await page.goto('/treino/');
    await expect(page.getByRole('heading', { level: 1, name: 'Treino' })).toBeVisible();
    expect(
      await page.evaluate(
        () =>
          [
            (navigator as Navigator & { standalone?: boolean }).standalone,
            window.matchMedia('(display-mode: fullscreen)').matches,
          ] as const,
      ),
    ).toEqual([false, true]);
    await page.clock.fastForward(AFTER_DELAY_MS);
    await expectSheetClosed(page);
  });
});
