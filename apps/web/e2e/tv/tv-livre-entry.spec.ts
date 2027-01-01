import { expect, expectNoHorizontalScroll, test } from '../fixtures';
import { settle } from '../screens/screen-helpers';
import { livreView } from './livre-mock';
import {
  SALA,
  SAMSUNG,
  tv,
  livre,
  setupTvLivre,
  signInAsGuest,
  button,
  sleepButton,
} from './tv-livre-helpers';

setupTvLivre();

test.describe('a entrada no menu da TV', () => {
  test('aparece para o dono com TV compatível e leva à tela', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('article[data-module="tv-livre"]')).toHaveCount(0);
    await expectNoHorizontalScroll(page);
    await page.goto('/tv');
    await page.getByRole('button', { name: 'Mais opções' }).click();
    await page.getByRole('link', { name: /TV Livre/ }).click();
    await expect(page).toHaveURL(/\/tv\/livre$/);
    await expect(page.getByRole('heading', { level: 1, name: 'TV Livre' })).toBeVisible();
  });

  test('não aparece no menu da Samsung', async ({ page }) => {
    tv.tvs = [{ ...SAMSUNG }];
    await page.goto('/tv');
    await settle(page);
    await page.getByRole('button', { name: 'Mais opções' }).click();
    await expect(page.getByRole('link', { name: /TV Livre/ })).toHaveCount(0);
    expect(livre.requests).toEqual([]);
  });

  test('não aparece para o convidado, e o endereço da tela o leva de volta à Início', async ({
    page,
  }) => {
    signInAsGuest(['module:tv', 'tv:control']);
    await page.goto('/');
    await expect(page.locator('article[data-module="tv"]')).toBeVisible();
    await expect(page.locator('article[data-module="tv-livre"]')).toHaveCount(0);
    await page.goto('/tv');
    await page.getByRole('button', { name: 'Mais opções' }).click();
    await expect(page.getByRole('link', { name: /TV Livre/ })).toHaveCount(0);
    await page.goto('/tv/livre');
    await expect(page).toHaveURL(/\/$/);
    await expect(page.locator('article[data-module="tv"]')).toBeVisible();
    // O convidado não pergunta nada ao TV Livre: o Modo Dormir da folha de energia não depende de pergunta.
    expect(livre.requests).toEqual([]);
  });

  test('quem só controla a TV apaga a tela pela folha de energia, sem Desligar nem agendar', async ({
    page,
  }) => {
    signInAsGuest(['module:tv', 'tv:control']);
    await page.goto('/tv');
    await page.getByRole('button', { name: 'Apagar a tela da TV' }).click();
    const sheet = page.getByRole('dialog');
    // A janela se chama Apagar a tela; não há título visível nem textos de apoio.
    await expect(page.getByRole('dialog', { name: 'Apagar a tela', exact: true })).toBeVisible();
    await expect(button(sheet, 'Desligar')).toHaveCount(0);
    await expect(sheet.getByText('Agendar')).toHaveCount(0);
    await sleepButton(sheet).click();
    await expect.poll(() => livre.to('POST', '/sleep').length).toBe(1);
  });

  test('o convidado com um agente antigo vê o Modo Dormir desligado e o aviso, sem pedido', async ({
    page,
  }) => {
    tv.tvs = [
      {
        ...SALA,
        capabilities: SALA.capabilities.filter((c) => c !== 'tv.livre.sleep-no-install.v1'),
      },
    ];
    signInAsGuest(['module:tv', 'tv:control']);
    await page.goto('/tv');
    await page.getByRole('button', { name: 'Apagar a tela da TV' }).click();
    const sheet = page.getByRole('dialog');
    await expect(sleepButton(sheet)).toBeDisabled();
    await expect(sheet.getByText('Peça para atualizar o agente do PC.')).toBeVisible();
    expect(livre.to('POST', '/sleep')).toEqual([]);
  });

  test('o Modo Dormir nunca some: sem o TV Livre na TV ele continua na folha e o pedido sai', async ({
    page,
  }) => {
    // Um PC reinstalado não sabe que o launcher está na TV; quem instala, se faltar, é o próprio pedido de dormir.
    livre.view = livreView({ installed: false });
    await page.goto('/tv');
    await button(page, 'Desligar a TV').click();
    const sheet = page.getByRole('dialog', { name: 'Desligar a TV', exact: true });
    await expect(sleepButton(sheet)).toBeEnabled();
    await sleepButton(sheet).click();
    await expect(sheet).toHaveCount(0);
    await expect.poll(() => livre.to('POST', '/sleep').length).toBe(1);
    expect(
      livre.requests.filter((request) => request.method === 'GET' && request.path === '/sleep'),
    ).toEqual([]);
  });

  test('a Samsung, que não roda o TV Livre, não mostra o Modo Dormir', async ({ page }) => {
    tv.tvs = [{ ...SAMSUNG }];
    await page.goto('/tv');
    await button(page, 'Desligar a TV').click();
    const sheet = page.getByRole('dialog', { name: 'Desligar a TV', exact: true });
    await expect(button(sheet, 'Desligar')).toBeVisible();
    await expect(sleepButton(sheet)).toHaveCount(0);
  });
});
