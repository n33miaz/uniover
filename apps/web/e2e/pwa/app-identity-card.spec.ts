import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Page } from '@playwright/test';
import { expect, expectNoHorizontalScroll, screenshot, test } from '../fixtures';

// Aviso de uma vez no app instalado cujo nome ou ícone mudou: só no Android (Chrome com o item "Revisar atualização do
// app"). No iPhone não há aviso. Tela do tamanho de um celular comum (390x844), como as capturas do aviso.
test.use({ viewport: { width: 390, height: 844 } });

const identity = JSON.parse(
  readFileSync(join(__dirname, '..', '..', 'public', 'app-identity.json'), 'utf8'),
) as Record<string, { identity: string }>;
const SEEN = 'uniover.app-identity.root';
const ANDROID_UA =
  'Mozilla/5.0 (Linux; Android 14; SM-S711B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Mobile Safari/537.36';

/**
 * A janela se acha aberta pelo ícone na tela de início (`display-mode: standalone` e, no iOS, `navigator.standalone`). No
 * Chromium o agente vira o de um Chrome 150 no Android: o do Pixel 7 do Playwright traz a versão do Chromium de teste, e o
 * aviso vale do Chrome 144 em diante (antes dele o navegador pergunta sozinho).
 */
async function simulateInstalledApp(page: Page, browserName: string) {
  await page.addInitScript(
    ({ androidUa }) => {
      Object.defineProperty(Navigator.prototype, 'standalone', {
        get: () => true,
        configurable: true,
      });
      if (androidUa) {
        Object.defineProperty(Navigator.prototype, 'userAgent', {
          get: () => androidUa,
          configurable: true,
        });
      }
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
    },
    { androidUa: browserName === 'chromium' ? ANDROID_UA : null },
  );
}

const card = (page: Page) => page.getByRole('region', { name: 'O app tem nome e ícone novos' });

test.describe('aviso de nome e ícone novos do app instalado', () => {
  test('aparece uma vez depois da mudança, nunca na primeira abertura, e não volta depois de "Entendi"', async ({
    page,
    browserName,
  }, testInfo) => {
    await simulateInstalledApp(page, browserName);
    // Instalação nova: só registra a identidade, sem aviso.
    await page.goto('/?uniover_app=root&uniover_rev=2');
    await expect(page.locator('app-root')).toBeAttached();
    await expect
      .poll(() => page.evaluate((key) => localStorage.getItem(key), SEEN))
      .toBe(identity['root'].identity);
    await expect(card(page)).toHaveCount(0);

    // O app ganhou outro nome ou ícone desde a última abertura.
    await page.evaluate((key) => localStorage.setItem(key, 'identidade-antiga'), SEEN);
    await page.goto('/?uniover_app=root&uniover_rev=2');
    if (browserName === 'webkit') {
      // No iPhone só registra: ver os novos custaria remover o app e entrar na conta de novo.
      await expect
        .poll(() => page.evaluate((key) => localStorage.getItem(key), SEEN))
        .toBe(identity['root'].identity);
      await expect(page.locator('app-update-banner')).toHaveCount(1);
      await expect(card(page)).toHaveCount(0);
      return;
    }
    await expect(card(page)).toBeVisible();
    await expect(card(page)).toContainText(/Revisar atualização do app/);
    await expectNoHorizontalScroll(page);
    // O esqueleto de abertura fica por cima de tudo enquanto se dissolve: a foto espera ele sumir de vez.
    await page.waitForFunction(() =>
      [...document.querySelectorAll<HTMLElement>('.bs-root')].every(
        (el) => getComputedStyle(el).opacity === '0',
      ),
    );
    await screenshot(page, testInfo.outputPath(`aviso-${testInfo.project.name}.png`));

    await card(page).getByRole('button', { name: 'Entendi' }).click();
    await expect(card(page)).toHaveCount(0);
    expect(await page.evaluate((key) => localStorage.getItem(key), SEEN)).toBe(
      identity['root'].identity,
    );
    await page.reload();
    await expect(page.locator('app-root')).toBeAttached();
    await page.waitForTimeout(500);
    await expect(card(page)).toHaveCount(0);
  });

  test('nunca aparece numa aba do navegador', async ({ page }) => {
    await page.addInitScript((key) => localStorage.setItem(key, 'identidade-antiga'), SEEN);
    await page.goto('/?uniover_app=root&uniover_rev=2');
    await expect(page.locator('app-root')).toBeAttached();
    await page.waitForTimeout(500);
    await expect(card(page)).toHaveCount(0);
  });
});
