import { Locator, Page } from '@playwright/test';

/** The icon of a module in the bar of the home. */
export const barIcon = (page: Page, id: string): Locator =>
  page.locator(`app-home-module-bar [data-id="${id}"] button`);

/** Brings the card of a module to the front, as a person does. */
export async function bringModule(page: Page, id: string): Promise<Locator> {
  await barIcon(page, id).click();
  return page.locator(`article.card.current[data-module="${id}"]`);
}

/** Opens a module from the home: its icon in the bar and then the button of its card. */
export async function openModule(page: Page, id: string): Promise<void> {
  await (await bringModule(page, id)).locator('a.card-link').click();
}
