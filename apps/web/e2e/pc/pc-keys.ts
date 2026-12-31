import { Page } from '@playwright/test';
import { expect } from '../fixtures';

/** The round keys at the bottom of the remote (left to right: Teclado, Setas, Atalhos, Mídia, Transferência). */
export const bottomKey = (
  page: Page,
  key: 'keyboard' | 'arrows' | 'shortcuts' | 'media' | 'clipboard',
) => page.locator(`app-pc-bottom-keys [data-key="${key}"]`);
/** The row of keys (Enter, Apagar, Esc, Tab, Mais teclas) only exists with the phone keyboard open. */
export async function openKeys(page: Page) {
  if ((await page.locator('app-pc-action-bar').count()) > 0) return;
  await bottomKey(page, 'keyboard').click();
  await expect(page.locator('app-pc-action-bar')).toBeVisible();
}
