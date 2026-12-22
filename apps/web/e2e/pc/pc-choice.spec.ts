import { Page } from '@playwright/test';
import { IdentityMock, mockIdentityApi } from '../auth/identity-mock';
import { expect, test } from '../fixtures';
import { expectNoA11yViolations, settle, smallTargets } from '../screens/screen-helpers';
import { installFakeEventSource, mockTvApi } from '../tv/tv-mock';
import { PcMock, PcStatusBody, READY, mockPcApi } from './pc-mock';

test.use({ serviceWorkers: 'block' });

const DESK = 'pc-desk';
const NOTEBOOK = 'pc-notebook';
const NAMES: Record<string, string> = { [DESK]: 'Desk', [NOTEBOOK]: 'Notebook' };

let identity: IdentityMock;
let pc: PcMock;
let online: Record<string, boolean>;
let removed: Set<string>;

/** What the API answers about one of the PCs of the account. */
function statusOf(id: string): PcStatusBody | null {
  if (removed.has(id)) return null;
  return {
    ...READY,
    online: online[id],
    agentId: id,
    name: NAMES[id],
    pcs: Object.keys(NAMES)
      .filter((agentId) => !removed.has(agentId))
      .map((agentId) => ({
        agentId,
        name: NAMES[agentId],
        online: online[agentId],
        current: agentId === id,
      })),
  };
}

test.beforeEach(async ({ context, page }) => {
  identity = await mockIdentityApi(context);
  identity.loggedIn = true;
  pc = await mockPcApi(context, identity);
  await mockTvApi(context, identity);
  await installFakeEventSource(page);
  online = { [DESK]: true, [NOTEBOOK]: true };
  removed = new Set();
  pc.status = statusOf(DESK)!;
  pc.statusOf = statusOf;
});

const title = (page: Page) => page.locator('h1 button.title');
const option = (page: Page, name: string) => page.getByRole('radio', { name: new RegExp(name) });
const commands = () => pc.requests.filter((r) => r.method === 'POST' && !r.path.startsWith('/rtc'));

async function open(page: Page) {
  await page.goto('/pc');
  await expect(title(page)).toHaveText('Desk');
  await settle(page);
}

test('with two PCs, the one picked by keyboard gets every command from then on, and is kept', async ({
  page,
}) => {
  await open(page);
  await title(page).click();
  await expect(option(page, 'Desk')).toBeChecked();
  expect(await smallTargets(page)).toEqual([]);
  await expectNoA11yViolations(page);

  await option(page, 'Desk').focus();
  await page.keyboard.press('ArrowDown');
  await expect(option(page, 'Notebook')).toBeFocused();
  await expect(option(page, 'Desk')).toBeChecked();
  await page.keyboard.press('Enter');
  await expect(title(page)).toHaveText('Notebook');

  const before = commands().length;
  await page.getByRole('button', { name: 'Energia do PC' }).click();
  await page.getByRole('button', { name: 'Desligar', exact: true }).click();
  const question = page.getByRole('dialog', { name: 'Desligar Notebook?' });
  await question.getByRole('button', { name: 'Desligar', exact: true }).click();
  await expect.poll(() => pc.sent('/power')).toEqual([{ action: 'SHUTDOWN', confirm: true }]);
  expect(
    new Set(
      commands()
        .slice(before)
        .map((r) => r.pcId),
    ),
  ).toEqual(new Set([NOTEBOOK]));

  await page.reload();
  await expect(title(page)).toHaveText('Notebook');
});

test('a PC that is off says so and offers the other; a removed one goes back to the default', async ({
  page,
}) => {
  online[NOTEBOOK] = false;
  await open(page);
  await title(page).click();
  await option(page, 'Notebook').click();
  await expect(page.getByRole('heading', { name: 'Notebook Está Desconectado' })).toBeVisible();
  await option(page, 'Desk').click();
  await expect(title(page)).toHaveText('Desk');
  await expect(page.locator('app-pc-bottom-keys')).toBeVisible();

  await title(page).click();
  await option(page, 'Notebook').click();
  await expect(page.getByRole('heading', { name: 'Notebook Está Desconectado' })).toBeVisible();
  removed.add(NOTEBOOK);
  pc.status = statusOf(DESK)!;
  await page.getByRole('button', { name: 'Tentar de Novo' }).click();
  await expect(page.getByRole('alert')).toContainText('Notebook não está mais na sua conta.');
  await expect(title(page)).toHaveText('Desk');
});
