import { Locator, Page } from '@playwright/test';
import { GUEST, IdentityMock, mockIdentityApi } from '../auth/identity-mock';
import { expect, test } from '../fixtures';
import { settle, smallTargets } from '../screens/screen-helpers';
import { LivreMock, livreView, mockLivreApi } from './livre-mock';
import { MockTv, TvMock, installFakeEventSource, mockTvApi } from './tv-mock';

/** Onde vão os prints (quem roda o teste aponta uma pasta); sem a variável, nenhum print é feito. */
export const SHOTS = process.env['TV_LIVRE_SHOTS'];

export const SALA: MockTv = {
  id: '11111111-1111-4111-8111-111111111111',
  name: 'Sala',
  isDefault: true,
  agentSlug: 'pc-sala',
  kind: 'android',
  online: true,
  capabilities: [
    'tv.remote',
    'tv.kind.android',
    'tv.adb',
    'tv.livre.v1',
    'tv.livre.sleep-no-install.v1',
  ],
};
export const SAMSUNG: MockTv = {
  ...SALA,
  name: 'Samsung',
  kind: 'samsung',
  capabilities: ['tv.remote', 'tv.kind.samsung', 'tv.key.v3'],
};

export let identity: IdentityMock;
export let tv: TvMock;
export let livre: LivreMock;

/** Chamado no topo de cada spec do TV Livre: os ganchos valem só para o arquivo que os registra. */
export function setupTvLivre() {
  // A API é simulada pelas rotas do Playwright, que não enxergam o que passa pelo service worker.
  test.use({ serviceWorkers: 'block' });

  test.beforeEach(async ({ context, page }) => {
    identity = await mockIdentityApi(context);
    tv = await mockTvApi(context, identity);
    // Depois do mock da TV: o Playwright atende primeiro a rota registrada por último.
    livre = await mockLivreApi(context, identity);
    livre.view = livreView({ installed: true, version: '0.1.0' });
    await installFakeEventSource(page);
    identity.loggedIn = true;
    tv.tvs = [{ ...SALA }];
    // Os nomes dos apps vêm dos atalhos que a TV já guarda; o quarto app não tem atalho (o nome sai do pacote).
    ['Filmes', 'Música', 'Jogos'].forEach((name, index) => (tv.shortcuts[index].tvLabel = name));
    for (const [index, shortcut] of tv.shortcuts.entries()) {
      shortcut.package = `exemplo.pacote.app${index + 1}`;
    }
  });
}

export function signInAsGuest(permissions: string[]) {
  identity.guests.push({
    id: '00000000-0000-4000-8000-000000000051',
    displayName: GUEST.displayName,
    email: GUEST.email,
    password: GUEST.password,
    createdAt: '2026-10-19T15:00:00Z',
    disabledAt: null,
    permissions,
  });
  identity.role = 'guest';
}

export const tabs = (page: Page) => page.getByRole('tablist', { name: 'Telas do TV Livre' });
export const tab = (page: Page, name: string) => tabs(page).getByRole('tab', { name, exact: true });
export const button = (root: Page | Locator, name: string) =>
  root.getByRole('button', { name, exact: true });
/** O Modo Dormir da folha de energia: o nome falado é o texto visível inteiro (título e dica), por isso o começo dele. */
export const sleepButton = (sheet: Locator) => sheet.getByRole('button', { name: /^Modo Dormir/i });
export const preview = (page: Page) => page.locator('app-livre-preview');
export const previewNames = (page: Page) => preview(page).locator('.name');
export const applyBar = (page: Page) => page.locator('.ui-action-bar');

export async function openLivre(page: Page, tabName = 'Home da TV') {
  await page.goto('/tv/livre');
  await expect(page.getByRole('heading', { level: 1, name: 'TV Livre' })).toBeVisible();
  if (livre.view.installed) {
    await expect(tabs(page)).toBeVisible();
    if (tabName !== 'Home da TV') await tab(page, tabName).click();
    await expect(tab(page, tabName)).toHaveAttribute('aria-selected', 'true');
  } else {
    // Sem o launcher só há a Instalação, sem a fileira de abas.
    await expect(page.locator('#livre-panel')).toBeAttached();
    await expect(tabs(page)).toHaveCount(0);
  }
  await settle(page);
}

export async function useScheme(page: Page, scheme: 'light' | 'dark') {
  await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
  await expect(page.locator('html')).toHaveAttribute('data-theme', scheme);
  await settle(page);
}

/**
 * Alvos de toque com menos de 44 px. Os campos escondidos de verdade (rádio, arquivo) ficam de fora: o alvo deles é o
 * rótulo que os envolve, conferido à parte.
 */
export async function expectBigTargets(page: Page) {
  const small = (await smallTargets(page)).filter((line) => !/^input "" 1x1$/.test(line));
  expect(small).toEqual([]);
}

export async function box(locator: Locator) {
  const found = await locator.boundingBox();
  expect(found, 'sem caixa na tela').not.toBeNull();
  return found!;
}
