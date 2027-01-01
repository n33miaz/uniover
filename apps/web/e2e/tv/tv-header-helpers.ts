import { Locator, Page } from '@playwright/test';
import { OWNER } from '../auth/identity-mock';
import { expect } from '../fixtures';
import { settle } from '../screens/screen-helpers';
import { TvMock, emitSse, waitForTvStream } from './tv-mock';

// A API é simulada pelas rotas do Playwright, que não enxergam o que passa pelo service worker.

export const PREFS_KEY = 'uniover.tv.prefs.v2.u1';
export async function signIn(page: Page) {
  await page.goto('/entrar');
  await page.getByLabel('E-mail').fill(OWNER.email);
  await page.getByLabel('Senha', { exact: true }).fill(OWNER.password);
  await page.getByRole('button', { name: 'Entrar', exact: true }).click();
  await expect(page).toHaveURL(/\/$/);
}

/** Entra e abre /tv; `prefs` já deixa escolhas guardadas, como se a pessoa tivesse personalizado antes. */
export async function openTvWith(page: Page, tv: TvMock, prefs?: Record<string, unknown>) {
  await signIn(page);
  if (prefs) {
    await page.evaluate(
      ([key, value]) => localStorage.setItem(key as string, JSON.stringify(value)),
      [PREFS_KEY, prefs] as const,
    );
  }
  await page.goto('/tv');
  await waitForTvStream(page, tv);
  await emitSse(page, 'tv.state', tv.state);
  await emitSse(page, 'tv.shortcuts', tv.shortcuts);
  await expect(page.getByRole('button', { name: 'OK', exact: true })).toBeVisible();
  await settle(page);
}

export const header = (page: Page) => page.locator('.tv > header.head');
export const backLink = (page: Page) =>
  header(page).getByRole('link', { name: 'Voltar ao Início' });
export const menuButton = (page: Page) => header(page).getByRole('button', { name: 'Mais opções' });
export const menuDialog = (page: Page) => page.getByRole('dialog', { name: 'Mais opções' });

export const powerButton = (page: Page) =>
  header(page).getByRole('button', { name: 'Desligar a TV' });
export const titleButton = (page: Page) =>
  header(page).getByRole('button', { name: /, personalizar$/ });
export const statusDot = (page: Page) =>
  header(page).getByRole('button', { name: /^Estado do controle:/ });
export const customizeDialog = (page: Page) => page.getByRole('dialog', { name: 'Personalizar' });
export const powerDialog = (page: Page) =>
  page.getByRole('dialog', { name: 'Desligar a TV', exact: true });
export const keyButton = (page: Page, name: string) =>
  page.getByRole('button', { name, exact: true });

export async function box(locator: Locator) {
  const found = await locator.boundingBox();
  expect(found, 'elemento sem caixa na tela').not.toBeNull();
  return found!;
}

export async function expectNoVerticalScroll(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollHeight - window.innerHeight,
  );
  expect(overflow, 'a tela não pode rolar na vertical').toBeLessThanOrEqual(0);
}

/**
 * O centro do nome (o texto, e também o <h1>) tem de coincidir com o centro da TELA, com ou sem a seta do seletor de TV. À
 * esquerda ficam a seta de voltar e os três pontos; à direita, o ponto de estado, colado à esquerda do desligar, e o
 * desligar. O ponto fica longe do nome.
 */
export async function expectTitleCentered(page: Page) {
  const viewport = await page.evaluate(() => window.innerWidth);
  const title = await box(header(page).locator('h1'));
  expect(Math.abs(title.x + title.width / 2 - viewport / 2), 'centro do nome').toBeLessThanOrEqual(
    2,
  );
  const text = await box(header(page).locator('.title-text'));
  expect(
    Math.abs(text.x + text.width / 2 - viewport / 2),
    'centro do texto do nome, seja qual for o que há ao lado',
  ).toBeLessThanOrEqual(2);

  const head = await box(header(page));
  const back = await box(backLink(page));
  const menu = await box(menuButton(page));
  const dot = await box(statusDot(page));
  const power = await box(powerButton(page));
  expect(Math.abs(back.x - head.x), 'a seta na ponta esquerda').toBeLessThanOrEqual(1);
  expect(Math.abs(menu.y - back.y), 'o menu na mesma linha da seta').toBeLessThanOrEqual(1);
  // Os alvos encostam, como o ponto e o desligar à direita; o desenho dos pontos é que guarda a folga (ver `headerGaps`).
  expect(menu.x - (back.x + back.width), 'o menu logo depois da seta').toBeGreaterThanOrEqual(-0.5);
  expect(menu.x - (back.x + back.width), 'e encostado nela').toBeLessThanOrEqual(1);
  expect(menu.x + menu.width, 'o menu não encosta no nome').toBeLessThanOrEqual(title.x + 0.5);
  expect(dot.x, 'o ponto fica depois do nome').toBeGreaterThanOrEqual(title.x + title.width - 0.5);
  expect(
    power.x - (dot.x + dot.width),
    'o ponto colado à esquerda do desligar',
  ).toBeGreaterThanOrEqual(-0.5);
  expect(power.x - (dot.x + dot.width), 'e perto dele').toBeLessThanOrEqual(8);
  expect(
    Math.abs(dot.y + dot.height / 2 - (power.y + power.height / 2)),
    'o ponto e o desligar no mesmo eixo',
  ).toBeLessThanOrEqual(1);
  expect(
    Math.abs(power.x + power.width - (head.x + head.width)),
    'o desligar na ponta direita',
  ).toBeLessThanOrEqual(1);
  expect(dot.x + dot.width, 'o ponto cabe na tela').toBeLessThanOrEqual(viewport);
  await expect(statusDot(page)).toBeVisible();
}

export async function choose(page: Page, label: string) {
  await customizeDialog(page).getByRole('button', { name: label, exact: true }).click();
}

export async function closeCustomize(page: Page) {
  await customizeDialog(page).getByRole('button', { name: 'Concluir' }).click();
  await expect(customizeDialog(page)).toHaveCount(0);
}
