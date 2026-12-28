import { Page } from '@playwright/test';
import { expect } from '../fixtures';
import { settle } from '../screens/screen-helpers';

export const status = (page: Page) => page.getByRole('status').filter({ hasText: /Conectado|Sem/ });

/** The remote draws its own header; each sub-page has the app header with its own title. */
const PAGE_TITLES: Readonly<Record<string, string>> = {
  '/pc/atalhos': 'Atalhos',
  '/pc/midia': 'Mídia',
  '/pc/energia': 'Energia do PC',
  '/pc/area-de-transferencia': 'Área de Transferência',
  '/pc/controles': 'Controles de Apps',
};

export async function openPc(page: Page, path = '/pc') {
  await page.goto(path);
  const title = PAGE_TITLES[path.split('?')[0]] ?? 'PC';
  await expect(page.getByRole('heading', { level: 1, name: title, exact: true })).toBeVisible();
  await expect(status(page)).toHaveText('Conectado');
  await settle(page);
}
