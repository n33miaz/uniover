import { type BrowserContext, type Locator, Page } from '@playwright/test';
import { expect } from '../fixtures';
import { openPc } from './pc-open';
import { PcMock, mockPcApi } from './pc-mock';
import { mockIdentityApi } from '../auth/identity-mock';
import { installFakeEventSource, mockTvApi } from '../tv/tv-mock';

/** Liga as APIs simuladas de que as telas do PC precisam, com a sessão já aberta, e devolve o PC simulado. */
export async function mockPcHouse(context: BrowserContext, page: Page): Promise<PcMock> {
  const identity = await mockIdentityApi(context);
  identity.loggedIn = true;
  const pc = await mockPcApi(context, identity);
  // A Início consulta o estado da casa e abre o fluxo de eventos da TV: sem ela as telas dependeriam da API real.
  await mockTvApi(context, identity);
  await installFakeEventSource(page);
  return pc;
}

/** Onde vão os prints (quem roda o teste aponta uma pasta); sem a variável, ficam em `test-results`. */
export const SHOTS = process.env['PC_SHOTS'] ?? 'test-results';

/** Arms a key for the next one, in the row over the phone keyboard. */
export async function arm(page: Page, name: 'Ctrl' | 'Alt' | 'Win') {
  await page
    .locator('app-pc-action-bar')
    .getByRole('group', { name: 'Teclas armadas' })
    .getByRole('button', { name, exact: true })
    .click();
}

/** Leaves the mouse for the page of the remotes, by the menu of the header. */
export async function openRemotes(page: Page) {
  await page.getByRole('button', { name: 'Mais opções', exact: true }).click();
  await page
    .getByRole('dialog', { name: 'Mais opções' })
    .getByRole('button', { name: 'Controles de Apps', exact: true })
    .click();
  await expect(page).toHaveURL(/\/pc\/controles$/);
}

/** Closes the phone keyboard: the row goes away and the bottom keys come back. */
export async function closeKeys(page: Page) {
  await page
    .locator('app-pc-action-bar')
    .getByRole('button', { name: 'Teclado', exact: true })
    .click();
  await expect(page.locator('app-pc-action-bar')).toHaveCount(0);
}

/** Abre um grupo de atalhos (um por vez: o que estava aberto fecha). */
export const openGroup = (scope: Page | Locator, name: string) =>
  scope.locator('app-pc-fold').getByRole('button', { name, exact: true }).click();

/** Os fixados de quem escolheu antes estes atalhos, mesmo os que a folha não lista mais. Deixa a aba Atalhos aberta. */
export async function pinOnly(page: Page, ids: readonly string[]) {
  await openPc(page, '/pc/atalhos');
  await page.getByRole('button', { name: 'Editar fixados' }).click();
  await page.locator('.cells.pinned [data-shortcut="copy"]').click();
  await page.evaluate((list) => {
    const name = Object.keys(localStorage).find((key) => key.startsWith('uniover.pc.pinned.v1.'))!;
    localStorage.setItem(name, JSON.stringify(list));
  }, ids);
  await openPc(page, '/pc/atalhos');
}

/** O botão esquerdo apertado pelo dedo parado: a superfície avisa na hora (sem esperar a resposta do PC). */
export async function longPress(page: Page, x: number, y: number) {
  await page.mouse.move(x, y);
  await page.mouse.down();
  await expect(page.locator('.pad.holding')).toBeVisible();
}

/** Os controles da tela que ficam atrás da barra de abas do app ou fora da janela (não deve haver nenhum). */
export async function hiddenControls(page: Page, skip = ''): Promise<string[]> {
  return page.evaluate((skipSelector) => {
    // The remote has no app tab bar (its own bottom keys are checked like any control): the limit is the window end.
    const bar = document.querySelector('app-tab-bar')?.getBoundingClientRect();
    const tabs = bar && bar.height > 0 ? bar : { top: window.innerHeight };
    const found: string[] = [];
    for (const element of document.querySelectorAll<HTMLElement>(
      'app-pc-page button, app-pc-page a',
    )) {
      if (skipSelector && element.closest(skipSelector)) continue;
      const box = element.getBoundingClientRect();
      if (box.width === 0 || box.height === 0) continue;
      if (box.bottom > tabs.top + 0.5 || box.top < 0 || box.right > window.innerWidth + 0.5) {
        const label = element.getAttribute('aria-label') ?? element.textContent?.trim() ?? '';
        found.push(`${label} bottom=${Math.round(box.bottom)} tabs=${Math.round(tabs.top)}`);
      }
    }
    return found;
  }, skip);
}
