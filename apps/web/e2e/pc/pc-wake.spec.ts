import { Page } from '@playwright/test';
import { mockIdentityApi } from '../auth/identity-mock';
import { expect, test } from '../fixtures';
import { expectNoA11yViolations, settle, smallTargets } from '../screens/screen-helpers';
import { installFakeEventSource, mockTvApi } from '../tv/tv-mock';
import { PcMock, PcStatusBody, READY, mockPcApi } from './pc-mock';

test.use({ serviceWorkers: 'block' });

const DESK = 'pc-desk';
const NOTEBOOK = 'pc-notebook';

let pc: PcMock;

/** Desk is the PC in use and is off; Notebook, of the same account, may be connected. */
function deskOff(notebookOnline: boolean): PcStatusBody {
  return {
    ...READY,
    online: false,
    agentId: DESK,
    name: 'Desk',
    pcs: [
      { agentId: DESK, name: 'Desk', online: false, current: true },
      { agentId: NOTEBOOK, name: 'Notebook', online: notebookOnline, current: false },
    ],
  };
}

test.beforeEach(async ({ context, page }) => {
  const identity = await mockIdentityApi(context);
  identity.loggedIn = true;
  pc = await mockPcApi(context, identity);
  await mockTvApi(context, identity);
  await installFakeEventSource(page);
  pc.status = deskOff(true);
});

const wakeButton = (page: Page) => page.getByRole('button', { name: 'Ligar Usando Notebook' });
const answer = (page: Page) => page.locator('app-pc-wake').getByRole('status');

async function open(page: Page) {
  await page.goto('/pc');
  await expect(page.getByRole('heading', { name: 'Desk Está Desconectado' })).toBeVisible();
  await settle(page);
}

test('a PC that is off is woken through the connected one, and the page says the request left', async ({
  page,
}) => {
  await open(page);
  await expect(wakeButton(page)).toBeVisible();
  expect(await smallTargets(page)).toEqual([]);
  await expectNoA11yViolations(page);
  expect(pc.wakes).toEqual([]);

  await wakeButton(page).click();
  await expect(answer(page)).toContainText('Pedido enviado. Se Desk ligar, aparece aqui');
  await expect(answer(page).locator('.ui-notice')).toHaveClass(/\bok\b/);
  expect(pc.wakes).toEqual([{ pcId: DESK, helperId: NOTEBOOK }]);
  await expect(wakeButton(page)).toBeEnabled();
  await expectNoA11yViolations(page);
});

test('a refused request shows the reason, which stays after the button is gone', async ({
  page,
}) => {
  await open(page);
  await expect(wakeButton(page)).toBeVisible();

  // Notebook disconnected after the page read the list: the API refuses and the next read no longer offers it.
  pc.wakeFailure = { status: 503, kind: 'agent-offline' };
  pc.status = deskOff(false);
  await wakeButton(page).click();
  await expect(answer(page)).toContainText('Notebook não está mais conectado. Nada foi enviado.');
  await expect(answer(page).locator('.ui-notice')).toHaveClass(/\bbad\b/);
  expect(pc.wakes).toEqual([{ pcId: DESK, helperId: NOTEBOOK }]);
  await expect(wakeButton(page)).toHaveCount(0);
  await expect(answer(page)).toContainText('Notebook não está mais conectado.');
  await expectNoA11yViolations(page);
});

test('without another connected PC there is no button to wake it', async ({ page }) => {
  pc.status = deskOff(false);
  await open(page);
  await expect(page.locator('app-pc-wake')).toBeHidden();
  await expect(wakeButton(page)).toHaveCount(0);
});
