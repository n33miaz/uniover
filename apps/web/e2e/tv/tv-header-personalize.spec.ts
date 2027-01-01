import { Page } from '@playwright/test';
import { IdentityMock, mockIdentityApi } from '../auth/identity-mock';
import { expect, expectNoHorizontalScroll, test } from '../fixtures';
import { smallTargets } from '../screens/screen-helpers';
import { TvMock, emitSse, installFakeEventSource, mockTvApi, waitForTvStream } from './tv-mock';

// A API é simulada pelas rotas do Playwright, que não enxergam o que passa pelo service worker.
import {
  openTvWith,
  header,
  titleButton,
  customizeDialog,
  keyButton,
  expectNoVerticalScroll,
  expectTitleCentered,
  choose,
  closeCustomize,
} from './tv-header-helpers';

// A API é simulada pelas rotas do Playwright, que não enxergam o que passa pelo service worker.
test.use({ serviceWorkers: 'block' });

let identity: IdentityMock;
let tv: TvMock;

test.beforeEach(async ({ context, page }) => {
  identity = await mockIdentityApi(context);
  tv = await mockTvApi(context, identity);
  await installFakeEventSource(page);
});

const openTv = (page: Page, prefs?: Record<string, unknown>) => openTvWith(page, tv, prefs);

test.describe('Personalizar', () => {
  test('tocar no título abre a folha, que não tem mais o apelido; a escolha visual vale na hora e fica', async ({
    page,
  }) => {
    await openTv(page);
    await titleButton(page).click();
    const sheet = customizeDialog(page);
    await expect(sheet).toBeVisible();
    // O foco não cai em campo nenhum: o teclado do aparelho não pode abrir sozinho.
    await expect(sheet.getByRole('button', { name: 'Concluir' })).toBeFocused();

    // Renomear saiu da folha (o apelido vem do nome guardado): não há campo de texto e o título segue "TV".
    await expect(sheet.getByLabel('Nome da TV')).toHaveCount(0);
    await expect(sheet.locator('input[type="text"]')).toHaveCount(0);
    await expect(header(page).getByRole('heading', { level: 1 })).toHaveText('TV');
    await expectTitleCentered(page);

    // Uma escolha visual vale na hora, com a folha ainda aberta.
    await sheet.getByRole('switch', { name: 'Mídia' }).uncheck();
    await expect(keyButton(page, 'Anterior')).toHaveCount(0);

    await closeCustomize(page);
    await expect(titleButton(page)).toBeFocused();

    // E fica depois de recarregar; "Restaurar Padrão" a devolve, sem mexer em nenhum apelido.
    await page.reload();
    await waitForTvStream(page, tv);
    await emitSse(page, 'tv.state', tv.state);
    await expect(keyButton(page, 'Anterior')).toHaveCount(0);

    await titleButton(page).click();
    await expect(sheet.getByRole('button', { name: 'Restaurar Padrão' })).toBeEnabled();
    await sheet.getByRole('button', { name: 'Restaurar Padrão' }).click();
    await expect(sheet.getByRole('switch', { name: 'Mídia' })).toBeChecked();
    await expect(sheet.getByRole('button', { name: 'Restaurar Padrão' })).toBeDisabled();
    await closeCustomize(page);
    await expect(keyButton(page, 'Anterior')).toBeVisible();
  });

  test('desligar os grupos de teclas esconde as teclas de mídia e o canal, e a escolha fica', async ({
    page,
  }) => {
    await openTv(page);
    await expect(keyButton(page, 'Mudo')).toBeVisible();
    await expect(keyButton(page, 'Próximo canal')).toBeVisible();

    await titleButton(page).click();
    const sheet = customizeDialog(page);
    await sheet.getByRole('switch', { name: 'Mídia' }).uncheck();
    await sheet.getByRole('switch', { name: 'Canal' }).uncheck();
    await closeCustomize(page);
    for (const name of ['Anterior', 'Pausar', 'Próxima', 'Próximo canal']) {
      await expect(keyButton(page, name)).toHaveCount(0);
    }
    // O mudo acompanha o volume, não a mídia: fica.
    await expect(keyButton(page, 'Mudo')).toBeVisible();
    await expect(keyButton(page, 'Teclado')).toBeVisible();
    await expect(page.getByRole('group', { name: 'Volume' })).toBeVisible();
    await expect(page.getByRole('group', { name: 'Canal' })).toHaveCount(0);
    await expectNoVerticalScroll(page);
    await expectNoHorizontalScroll(page);
    expect(await smallTargets(page)).toEqual([]);

    await page.reload();
    await waitForTvStream(page, tv);
    await emitSse(page, 'tv.state', tv.state);
    await expect(keyButton(page, 'Voltar')).toBeVisible();
    await expect(keyButton(page, 'Anterior')).toHaveCount(0);
    await expect(page.getByRole('group', { name: 'Canal' })).toHaveCount(0);
  });

  test('a página inicial do palco escolhida vale ao abrir, e "última usada" lembra a da aba', async ({
    page,
  }) => {
    // Números e touchpad são opcionais (Personalizar); ligados, o palco tem três páginas e nenhum ponto de página.
    const current = () => page.locator('.pager .panel:not([inert])').getAttribute('data-page');
    const turnLeft = async () => {
      await page.locator('.pager').focus();
      await page.keyboard.press('ArrowLeft');
    };

    await openTv(page, { startPage: 'touchpad', showNumbers: true, showTouchpad: true });
    await expect.poll(current).toBe('touchpad');
    await expect(page.locator('app-page-dots')).toHaveCount(0);

    await turnLeft();
    await expect.poll(current).toBe('numbers');
    await page.reload();
    await waitForTvStream(page, tv);
    // Escolhida a página fixa, a que a aba lembra não manda.
    await expect.poll(current).toBe('touchpad');

    await titleButton(page).click();
    await choose(page, 'Última usada');
    await closeCustomize(page);
    await turnLeft();
    await expect.poll(current).toBe('numbers');
    await page.reload();
    await waitForTvStream(page, tv);
    await expect.poll(current).toBe('numbers');
  });

  test('por padrão o palco é só o direcional: números e touchpad só aparecem ligados em Personalizar', async ({
    page,
  }) => {
    await openTv(page);
    await expect(page.locator('.pager .panel')).toHaveCount(1);
    await expect(page.getByRole('button', { name: 'Número 1', exact: true })).toHaveCount(0);
    await expect(page.locator('app-page-dots')).toHaveCount(0);
  });
});
