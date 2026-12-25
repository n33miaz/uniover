import { Page } from '@playwright/test';
import { expect } from '../fixtures';
import { IPHONE, useDevice } from '../install/device';
import { GUEST } from './identity-mock';

/** Who accepts the invite: what the form asks for. */
interface Guest {
  readonly email: string;
  readonly password: string;
}

/**
 * Opens the form of an invite. The browser of an iPhone project runs on another system and says so in
 * `navigator.platform`: the app would doubt the device and leave the last step by itself, in a race with the tap. Here
 * the page sees a whole iPhone, so the step always waits.
 */
export async function openInvite(page: Page, token: string): Promise<void> {
  if (/\biPhone\b/.test(await page.evaluate(() => navigator.userAgent))) {
    await useDevice(page, IPHONE);
  }
  await page.goto(`/convite#${token}`);
  await expect(
    page.getByRole('heading', { level: 1, name: 'Criar Conta', exact: true }),
  ).toBeVisible();
}

/** Sends the form that is already filled and goes on from the last step, which waits for the person. */
export async function finishInvite(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Continuar', exact: true }).click();
  // The form also has a "Continuar": only after this title is the button the one of the last step.
  await expect(page.getByRole('heading', { level: 1, name: 'Tudo pronto' })).toBeVisible();
  await page
    .locator('app-invite-ready')
    .getByRole('button', { name: /^(Usar no navegador|Continuar)$/ })
    .click();
}

/** Accepts an invite from the link to the first screen after it. */
export async function acceptInvite(page: Page, token: string, guest: Guest = GUEST): Promise<void> {
  await openInvite(page, token);
  await page.getByLabel('E-mail').fill(guest.email);
  await page.getByLabel('Senha', { exact: true }).fill(guest.password);
  await page.getByLabel('Repita a senha').fill(guest.password);
  await finishInvite(page);
}
