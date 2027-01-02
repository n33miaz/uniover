import { Page } from '@playwright/test';
import { expect, test } from '../fixtures';
import { installFakeEventSource } from '../tv/tv-mock';
import { openModule } from '../home/open-module';
import {
  AFTER_DELAY_MS,
  UA,
  expectSheetClosed,
  setupInstallHint,
  settleTv,
  sheetOf,
  showHome,
  signInAsOwner,
  simulateInstallPrompt,
  simulateStandalone,
  storedMemory,
} from './install-hint.support';

setupInstallHint();

test.describe('cada módulo é um app: a memória e o pedido de instalação são por escopo', () => {
  test.use({ userAgent: UA.android });

  const trainingHeading = (page: Page) => page.getByRole('heading', { level: 1, name: 'Treino' });

  /** Como `simulateInstallPrompt`, mas lembra (na sessão, que sobrevive à troca de página) em que endereço o pedido foi usado. */
  async function simulateRecordingPrompt(page: Page) {
    await page.addInitScript(() => {
      const timer = setInterval(() => {
        const event = new Event('beforeinstallprompt', { cancelable: true });
        Object.assign(event, {
          prompt: async () => {
            const used: string[] = JSON.parse(sessionStorage.getItem('promptUsedAt') ?? '[]');
            used.push(location.pathname);
            sessionStorage.setItem('promptUsedAt', JSON.stringify(used));
          },
          userChoice: Promise.resolve({ outcome: 'accepted' }),
        });
        if (!window.dispatchEvent(event)) clearInterval(timer);
      }, 150);
      setTimeout(() => clearInterval(timer), 20_000);
    });
  }

  test('o UniOver geral instalado (e "nunca") não silencia a dica do Treino', async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem(
        'uniover.install-hint.v1',
        JSON.stringify({ installed: true, never: true }),
      );
    });
    await simulateInstallPrompt(page);
    await signInAsOwner();
    await page.goto('/treino');
    await expect(trainingHeading(page)).toBeVisible();
    await expect(sheetOf(page)).toBeVisible({ timeout: 10_000 });
    await sheetOf(page).getByRole('button', { name: 'Agora Não' }).click();
    await expectSheetClosed(page);
    // O "Agora Não" do Treino fica na chave do Treino; a da raiz continua como estava.
    expect(await storedMemory(page, 'treino')).toEqual({ dismissedAt: expect.any(Number) });
    expect(await storedMemory(page)).toEqual({ installed: true, never: true });
  });

  test('Treino aberto dentro do app geral no Android não abre a folha sozinha (dentro do app instalado nunca)', async ({
    page,
  }) => {
    await simulateStandalone(page);
    await page.addInitScript(() => {
      localStorage.setItem('uniover.install-hint.v1.treino', JSON.stringify({ installed: true }));
    });
    await signInAsOwner();
    await page.goto('/?uniover_app=root&uniover_rev=2');
    await openModule(page, 'training');
    await expect(trainingHeading(page)).toBeVisible();
    await page.clock.fastForward(AFTER_DELAY_MS);
    await expectSheetClosed(page);
  });

  test('pedir para instalar a TV num documento carregado na raiz faz carga completa em /tv/ e usa o pedido da TV', async ({
    page,
  }) => {
    await simulateRecordingPrompt(page);
    await installFakeEventSource(page);
    await signInAsOwner();
    await showHome(page);
    await sheetOf(page).getByRole('button', { name: 'Agora Não' }).click({ timeout: 10_000 });
    await expectSheetClosed(page);

    // Navegação por dentro do app até a TV: continua o mesmo documento (sem recarregar). A folha automática já foi
    // mostrada nesta sessão e não repete por app: o pedido da TV vem da linha de Personalizar, que a pessoa toca.
    await page.evaluate(
      () => ((window as unknown as { sameDocument: boolean }).sameDocument = true),
    );
    await openModule(page, 'tv');
    await settleTv(page);
    expect(
      await page.evaluate(() => (window as unknown as { sameDocument?: boolean }).sameDocument),
    ).toBe(true);
    await page.clock.fastForward(AFTER_DELAY_MS);
    await expectSheetClosed(page);
    await page
      .locator('header.head')
      .getByRole('button', { name: /, personalizar$/ })
      .click();
    await page
      .getByRole('dialog', { name: 'Personalizar' })
      .getByRole('button', { name: /^Adicionar à Tela de Início/ })
      .click();

    // O pedido guardado ainda é o da raiz: instalar a TV recarrega a página inteira no escopo dela.
    const sheet = sheetOf(page);
    await expect(sheet).toBeVisible();
    await sheet.getByRole('button', { name: 'Criar um Atalho' }).click();

    // Carga completa: o documento mudou, o marcador saiu do endereço e a folha reabre com o pedido da TV.
    await expect
      .poll(() =>
        page.evaluate(() => (window as unknown as { sameDocument?: boolean }).sameDocument),
      )
      .toBeUndefined();
    await expect(page).toHaveURL(/\/tv\/?$/);
    expect(new URL(page.url()).search).toBe('');
    await expect(page.locator('head link[rel="manifest"]')).toHaveAttribute(
      'href',
      '/tv/manifest.webmanifest',
    );
    await expect(sheet).toBeVisible({ timeout: 10_000 });
    await sheet.getByRole('button', { name: 'Criar um Atalho' }).click();
    await expectSheetClosed(page);
    // O pedido do navegador só foi usado depois da carga em /tv/.
    expect(
      await page.evaluate(() => JSON.parse(sessionStorage.getItem('promptUsedAt') ?? '[]')),
    ).toEqual([expect.stringMatching(/^\/tv\/?$/)]);
  });

  test('no app do Treino já instalado a folha nunca abre sozinha, mesmo com a memória vazia', async ({
    page,
  }) => {
    await simulateStandalone(page);
    await signInAsOwner();
    await page.goto('/treino/?uniover_app=treino&uniover_rev=2');
    await expect(trainingHeading(page)).toBeVisible();
    await page.clock.fastForward(AFTER_DELAY_MS);
    await expectSheetClosed(page);
  });
});
