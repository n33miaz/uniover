import { Page } from '@playwright/test';
import { expect, test } from '../fixtures';
import { installFakeEventSource } from '../tv/tv-mock';
import { openModule } from '../home/open-module';
import {
  AFTER_DELAY_MS,
  expectSheetClosed,
  identity,
  setupInstallHint,
  settleTv,
  sheetOf,
  showHome,
  signInAsOwner,
  simulateStandalone,
  storedMemory,
  wipeSiteData,
} from './install-hint.support';

setupInstallHint();

/** Faz a janela se achar em `display-mode: standalone` (o padrão), sem `navigator.standalone`: o outro sinal de app instalado. */
async function simulateDisplayModeStandalone(page: Page) {
  await page.addInitScript(() => {
    Object.defineProperty(Navigator.prototype, 'standalone', {
      get: () => false,
      configurable: true,
    });
    const original = window.matchMedia.bind(window);
    window.matchMedia = (query: string) =>
      query === '(display-mode: standalone)'
        ? ({
            matches: true,
            media: query,
            addEventListener: () => undefined,
            removeEventListener: () => undefined,
          } as unknown as MediaQueryList)
        : original(query);
  });
}

/**
 * O relato da Alice (iPhone, app na tela de início havia muito tempo, respondeu várias vezes): a dica não pode voltar para
 * quem já instalou nem para quem já respondeu, nem depois de o Safari apagar os dados do site, atualizar a conta ou recarregar.
 */
test.describe('iPhone: quem já instalou ou já respondeu não é perguntado de novo', () => {
  test.beforeEach(() => {
    test.skip(
      test.info().project.name !== 'iphone-12',
      'o relato é do iPhone (Safari e app da tela de início)',
    );
  });

  const HOME = /Bom dia|Boa tarde|Boa noite/;
  const homeReady = (page: Page) =>
    expect(page.getByRole('heading', { level: 1 })).toHaveText(HOME);

  test.describe('dentro do app instalado', () => {
    for (const [name, simulate] of [
      ['navigator.standalone', simulateStandalone],
      ['display-mode: standalone', simulateDisplayModeStandalone],
    ] as const) {
      test(`(${name}) nunca abre: nem na carga, nem depois de recarregar, nem ao renovar a sessão`, async ({
        page,
      }) => {
        await simulate(page);
        await signInAsOwner();
        await page.goto('/');
        await homeReady(page);
        await page.clock.fastForward(AFTER_DELAY_MS * 3);
        await expectSheetClosed(page);

        // O app foi reaberto várias vezes (o iOS o encerra em segundo plano).
        for (let i = 0; i < 3; i++) {
          await page.reload();
          await homeReady(page);
          await page.clock.fastForward(AFTER_DELAY_MS * 3);
          await expectSheetClosed(page);
        }

        // "Atualizar a conta": o token vence e o app renova a sessão sozinho; a folha não reaparece por isso.
        const tokensBefore = identity.issuedTokens.length;
        await page.clock.fastForward(11 * 60 * 1000);
        await expect.poll(() => identity.issuedTokens.length).toBeGreaterThan(tokensBefore);
        await page.clock.fastForward(AFTER_DELAY_MS * 3);
        await expectSheetClosed(page);
        await homeReady(page);
      });
    }

    test('o atalho do UniOver geral aberto em /treino e na TV (outros apps para o navegador) não abre a folha sozinha', async ({
      page,
    }) => {
      await simulateStandalone(page);
      await signInAsOwner();
      await page.goto('/?uniover_app=root&uniover_rev=2');
      await homeReady(page);
      await openModule(page, 'training');
      await expect(page.getByRole('heading', { level: 1, name: 'Treino' })).toBeVisible();
      await page.clock.fastForward(AFTER_DELAY_MS * 3);
      await expectSheetClosed(page);

      await installFakeEventSource(page);
      await page.goto('/tv');
      await settleTv(page);
      await page.clock.fastForward(AFTER_DELAY_MS * 3);
      await expectSheetClosed(page);
    });

    test('"instalado" é do aparelho: fica na memória dele e nunca vai para a conta', async ({
      page,
    }) => {
      await simulateStandalone(page);
      await signInAsOwner();
      await page.goto('/');
      await homeReady(page);
      await expect.poll(() => storedMemory(page)).toEqual({ installed: true });
      await page.clock.fastForward(AFTER_DELAY_MS * 3);
      await expectSheetClosed(page);
      // Nada foi enviado: a conta só guarda "Agora Não" e "nunca".
      expect(identity.installHintWrites).toBe(0);
      expect(identity.installHints).toEqual({});
    });
  });

  test.describe('no Safari', () => {
    test('a folha que abriu e foi ignorada não volta ao recarregar, nem na sessão, nem com os dados apagados', async ({
      page,
    }) => {
      await signInAsOwner();
      await showHome(page);
      await expect(sheetOf(page)).toBeVisible({ timeout: 10_000 });
      // Sem responder: o iOS mata a página ou a atualização a recarrega com a folha aberta.
      await page.reload();
      await homeReady(page);
      await page.clock.fastForward(AFTER_DELAY_MS * 3);
      await expectSheetClosed(page);

      // O Safari apaga o que o site guardou (7 dias sem uso): só a conta se lembra.
      await expect.poll(() => identity.installHintWrites).toBeGreaterThan(0);
      await wipeSiteData(page);
      await page.reload();
      await homeReady(page);
      await page.clock.fastForward(AFTER_DELAY_MS * 3);
      await expectSheetClosed(page);
    });

    test('"Agora Não" vale 30 dias: a conta o repassa, e só depois disso a folha volta uma vez', async ({
      page,
    }) => {
      await signInAsOwner();
      await showHome(page);
      await expect(sheetOf(page)).toBeVisible({ timeout: 10_000 });
      await sheetOf(page).getByRole('button', { name: 'Agora Não' }).click();
      await expectSheetClosed(page);
      await expect.poll(() => identity.installHintWrites).toBeGreaterThan(0);

      // 29 dias depois, com os dados do site apagados: ainda não.
      await jumpDays(page, 29);
      await wipeSiteData(page);
      await page.reload();
      await homeReady(page);
      await page.clock.fastForward(AFTER_DELAY_MS * 3);
      await expectSheetClosed(page);

      // Passados os 30 dias, volta uma vez (um lembrete gentil) e não mais nessa sessão.
      await jumpDays(page, 2);
      await wipeSiteData(page);
      await page.reload();
      await homeReady(page);
      await expect(sheetOf(page)).toBeVisible({ timeout: 10_000 });
      await sheetOf(page).getByRole('button', { name: 'Agora Não' }).click();
      await page.reload();
      await homeReady(page);
      await page.clock.fastForward(AFTER_DELAY_MS * 3);
      await expectSheetClosed(page);
    });

    test('"Já Instalei" fica no aparelho para sempre, em qualquer tempo, e nunca vai para a conta', async ({
      page,
    }) => {
      await signInAsOwner();
      await showHome(page);
      await expect(sheetOf(page)).toBeVisible({ timeout: 10_000 });
      await sheetOf(page).getByRole('button', { name: 'Já Instalei' }).click();
      await expectSheetClosed(page);
      expect(await storedMemory(page)).toEqual({
        dismissedAt: expect.any(Number),
        installed: true,
      });
      for (const answers of Object.values(identity.installHints)) {
        for (const answer of Object.values(answers)) expect(answer).not.toHaveProperty('installed');
      }

      await jumpDays(page, 400);
      await page.reload();
      await homeReady(page);
      await page.clock.fastForward(AFTER_DELAY_MS * 3);
      await expectSheetClosed(page);
    });
  });
});

/** Avança o relógio da página por dias (o `fastForward` do Playwright não aceita mais que ~24 dias de uma vez). */
async function jumpDays(page: Page, days: number) {
  const now = await page.evaluate(() => Date.now());
  await page.clock.setSystemTime(now + days * 24 * 60 * 60 * 1000);
}
