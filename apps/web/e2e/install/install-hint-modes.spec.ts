import { expect, expectNoHorizontalScroll, screenshot, test } from '../fixtures';
import {
  AFTER_DELAY_MS,
  SHOTS,
  UA,
  expectNoA11yViolationsInSheet,
  expectNoSeriousViolations,
  expectSheetClosed,
  expectTargets44,
  expectTargets44Of,
  rowOf,
  setupInstallHint,
  settleAnimations,
  sheetOf,
  showHome,
  signInAsOwner,
  simulateInstallPrompt,
  useScheme,
} from './install-hint.support';

setupInstallHint();

/**
 * Um modo por vez, com o agente de usuário certo (vale nos dois projetos). Cada modo roda em dois testes, claro e
 * escuro, e cada um faz só o que precisa: abre a folha pela linha de Ajustes, confere, passa o axe e tira o print.
 * Testes pequenos: no WebKit do runner Linux print e axe levam várias vezes o tempo do Windows.
 */
const MODES = [
  { name: 'ios-safari', ua: UA.safari, native: false, buttons: ['Fechar'] },
  { name: 'ios-chrome', ua: UA.chrome, native: false, buttons: ['Fechar'] },
  { name: 'ios-in-app', ua: UA.instagram, native: false, buttons: ['Copiar Endereço', 'Fechar'] },
  {
    name: 'native',
    ua: UA.android,
    native: true,
    buttons: ['Instalar o App', 'Criar um Atalho', 'Fechar'],
  },
] as const;

for (const mode of MODES) {
  test.describe(`modo ${mode.name}`, () => {
    test.use({ userAgent: mode.ua });

    for (const scheme of ['light', 'dark'] as const) {
      test(`a linha de Ajustes abre a folha deste modo: conteúdo, alvos, axe e print (${scheme})`, async ({
        page,
      }, info) => {
        if (mode.native) await simulateInstallPrompt(page);
        await signInAsOwner();
        await page.goto('/ajustes/aparencia');
        await expect(rowOf(page)).toBeVisible();
        await expect(page.locator('app-install-hint-row .ui-tile')).toBeVisible();
        // A linha tem 44 px ou mais nos dois lados (sem rolar a tela: o clique abaixo já leva a linha à vista).
        await expectTargets44Of(rowOf(page));
        await rowOf(page).click();

        const sheet = sheetOf(page);
        await expect(sheet).toBeVisible();
        // Aberta pela pessoa: sem "Agora Não" nem "Não Mostrar de Novo".
        await expect(sheet.getByRole('button')).toHaveText(mode.buttons);
        await useScheme(page, scheme);
        await expectNoHorizontalScroll(page);
        await expectTargets44(page);

        if (scheme === 'light') {
          const items = sheet.getByRole('listitem');
          const titles = sheet.locator('.step-title');
          if (mode.name === 'ios-in-app') {
            await expect(items).toHaveCount(4);
            await expect(titles.first()).toHaveText('Abra este endereço no Safari');
            await expect(sheet.getByRole('button', { name: 'Copiar Endereço' })).toBeVisible();
          } else if (!mode.native) {
            await expect(items).toHaveCount(3);
            await expect(titles.first()).toHaveText('Toque em Compartilhar');
          }
          if (mode.name === 'ios-chrome') {
            await expect(sheet).toContainText('No Chrome e no Edge ele fica na barra de endereço');
          }
          if (mode.name === 'ios-safari' || mode.name === 'ios-in-app') {
            await expect(sheet).toContainText('Se você abriu pelo WhatsApp');
          }
        }

        await expectNoSeriousViolations(page);
        await expectNoA11yViolationsInSheet(page);
        await screenshot(page, `${SHOTS}/${mode.name}-${scheme}-${info.project.name}.png`);
      });
    }
  });
}

test.describe('modo native: o app e o atalho', () => {
  test.use({ userAgent: UA.android });

  test('a folha automática mostra o app e o atalho; Criar um Atalho chama o pedido do navegador e fecha a folha', async ({
    page,
  }, info) => {
    await simulateInstallPrompt(page);
    await signInAsOwner();
    await showHome(page);
    const sheet = sheetOf(page);
    await expect(sheet).toBeVisible({ timeout: 10_000 });
    await expect(sheet.getByRole('button')).toHaveText([
      'Instalar o App',
      'Criar um Atalho',
      'Agora Não',
      'Não Mostrar de Novo',
    ]);
    await expect(sheet.getByRole('button', { name: 'Instalar o App' })).toBeFocused();
    await settleAnimations(page);
    for (const scheme of ['light', 'dark'] as const) {
      await useScheme(page, scheme);
      await screenshot(page, `${SHOTS}/native-auto-${scheme}-${info.project.name}.png`);
    }

    await sheet.getByRole('button', { name: 'Criar um Atalho' }).click();
    await expectSheetClosed(page);
    expect(
      await page.evaluate(
        () => (window as unknown as { __installPrompted?: boolean }).__installPrompted,
      ),
    ).toBe(true);
    // Aceito: o pedido do navegador valeu uma vez e a linha de Aparência some. A navegação é por dentro do app: recarregar
    // a página faria o script de teste disparar o pedido de novo, o que um navegador real não faz depois de instalar.
    await page.evaluate(() => {
      history.pushState(null, '', '/ajustes/aparencia');
      dispatchEvent(new PopStateEvent('popstate', { state: null }));
    });
    await expect(page.getByRole('heading', { level: 1, name: 'Aparência' })).toBeVisible();
    await expect(rowOf(page)).toHaveCount(0);
  });

  test('a ação principal da folha automática leva à página do app, e a folha não volta', async ({
    page,
  }) => {
    await signInAsOwner();
    await showHome(page);
    const sheet = sheetOf(page);
    await expect(sheet).toBeVisible({ timeout: 10_000 });
    await expect(sheet.getByRole('button')).toHaveText([
      'Instalar o App',
      'Agora Não',
      'Não Mostrar de Novo',
    ]);
    await sheet.getByRole('button', { name: 'Instalar o App' }).click();
    await expect(page).toHaveURL(/\/instalar$/);
    await expect(page.getByRole('link', { name: 'Baixar o app' })).toBeVisible();

    await page.getByRole('button', { name: 'Voltar', exact: true }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(/Bom dia|Boa tarde|Boa noite/);
    await page.clock.fastForward(AFTER_DELAY_MS);
    await expectSheetClosed(page);
  });
});

test.describe('modo ios-in-app: copiar o endereço', () => {
  test.use({ userAgent: UA.instagram });

  test('"Copiar Endereço" confirma em uma região de status e copia o endereço sem busca', async ({
    page,
    context,
    browserName,
  }, info) => {
    if (browserName === 'chromium') {
      await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    }
    await signInAsOwner();
    await page.goto('/ajustes/aparencia');
    await rowOf(page).click();
    const sheet = sheetOf(page);
    await expect(sheet).toBeVisible();
    await sheet.getByRole('button', { name: 'Copiar Endereço' }).click();

    const status = sheet.getByRole('status');
    // Onde a Clipboard API é recusada o app tenta copiar por seleção; se nada copiar, mostra o endereço na mão.
    await expect(status).toHaveText(/Endereço copiado|Toque e segure/);
    if (browserName === 'chromium') {
      await expect(status).toContainText('Endereço copiado');
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
        new URL('/ajustes/aparencia', page.url()).href,
      );
    }
    await settleAnimations(page);
    await screenshot(page, `${SHOTS}/ios-in-app-copied-${info.project.name}.png`);
  });
});
