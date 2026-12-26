import AxeBuilder from '@axe-core/playwright';
import { Page } from '@playwright/test';
import { expect, expectNoHorizontalScroll, test } from '../fixtures';
import { countRows } from '../training/support/training-pages';
import { TrainingServer, mockTrainingApi } from '../training/support/training-server';
import { GUEST, IdentityMock, OWNER, OWNER_ID, mockIdentityApi } from './identity-mock';

// A API é simulada pelas rotas do Playwright, que não enxergam o que passa pelo service worker.
test.use({ serviceWorkers: 'block', timezoneId: 'America/Sao_Paulo', locale: 'pt-BR' });

const GUEST_ID = '00000000-0000-4000-8000-000000000091';
const ERASE_MARK = 'uniover.device-data.erase-v2';

let identity: IdentityMock;
let server: TrainingServer;

test.beforeEach(async ({ context, page }) => {
  identity = await mockIdentityApi(context);
  server = await mockTrainingApi(context);
  identity.guests.push({
    id: GUEST_ID,
    displayName: GUEST.displayName,
    email: GUEST.email,
    password: GUEST.password,
    createdAt: '2026-10-21T15:00:00Z',
    disabledAt: null,
    permissions: ['module:training'],
  });
  // A resposta da dica de atalho é por conta, e só a primeira que entra herda a do aparelho (`installHintSilenced`): sem isto
  // a folha automática abre para a segunda conta e cobre o "Sair".
  for (const id of [OWNER_ID, GUEST_ID]) {
    identity.installHints[id] = { root: { never: true }, treino: { never: true } };
  }
  await page.emulateMedia({ reducedMotion: 'reduce' });
});

const choice = (page: Page) =>
  page.getByRole('switch', { name: 'Apagar também os dados guardados neste aparelho' });
const leaveButton = (page: Page) => page.getByRole('button', { name: 'Sair', exact: true });
const lossSheet = (page: Page) =>
  page.getByRole('dialog', { name: 'Apagar o Que Só Existe Aqui?' });

async function signIn(page: Page, who: { email: string; password: string }) {
  await expect(page).toHaveURL(/\/entrar/);
  await page.getByLabel('E-mail').fill(who.email);
  await page.getByLabel('Senha', { exact: true }).fill(who.password);
  await page.getByRole('button', { name: 'Entrar', exact: true }).click();
  await expect(page).not.toHaveURL(/\/entrar/);
}

/** Navega pelo roteador, sem recarregar: os bancos abertos continuam abertos, como no uso de verdade. */
async function goInApp(page: Page, path: string) {
  await page.evaluate((to) => {
    history.pushState(null, '', to);
    window.dispatchEvent(new PopStateEvent('popstate'));
  }, path);
}

/** Registra uma medida pela tela do Corpo; ela fica no banco local da conta. */
async function saveMeasure(page: Page, account: string) {
  await goInApp(page, '/treino/corpo');
  const intro = page.getByRole('button', { name: 'Entendi' });
  const measures = page.getByRole('button', { name: /^Medidas\b/ });
  await expect(intro.or(measures).first()).toBeVisible();
  if (await intro.isVisible()) await intro.click();
  await measures.click();
  const sheet = page.getByRole('dialog', { name: 'Registrar Medidas e Gordura' });
  await sheet.getByLabel('Tórax', { exact: true }).fill('96');
  await sheet.getByRole('button', { name: 'Salvar Medidas' }).click();
  await expect(sheet).toBeHidden();
  await expect.poll(() => countRows(page, 'bodyEntries', account)).toBeGreaterThan(0);
}

/** Guarda uma foto de progresso pela tela do Corpo; ela nunca vai para o servidor. */
async function savePhoto(page: Page, account: string) {
  await goInApp(page, '/treino/corpo');
  const intro = page.getByRole('button', { name: 'Entendi' });
  const tab = page.getByRole('button', { name: 'Fotos', exact: true });
  await expect(intro.or(tab).first()).toBeVisible();
  if (await intro.isVisible()) await intro.click();
  await tab.click();
  const image = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 2;
    canvas.getContext('2d')!.fillRect(0, 0, 2, 2);
    return canvas.toDataURL('image/png').split(',')[1];
  });
  await page.locator('app-body-photo-panel input[type="file"]').setInputFiles({
    name: 'progresso.png',
    mimeType: 'image/png',
    buffer: Buffer.from(image, 'base64'),
  });
  await expect.poll(() => countRows(page, 'photos', account)).toBe(1);
}

async function openProfile(page: Page) {
  await goInApp(page, '/ajustes/perfil');
  await expect(leaveButton(page)).toBeVisible();
}

/** O que há no aparelho com o id de uma conta: os bancos e as chaves, menos a do tema. */
function stored(page: Page, account: string): Promise<{ databases: string[]; keys: string[] }> {
  return page.evaluate(async (id) => {
    const databases = (await indexedDB.databases()).map((db) => db.name ?? '');
    return {
      databases: databases.filter((name) => name.includes(id)).sort(),
      keys: Object.keys(localStorage).filter(
        (key) => key.split('.').includes(id) && !key.startsWith('uniover.theme.'),
      ),
    };
  }, account);
}
const NOTHING = { databases: [], keys: [] };
const mark = (page: Page) => page.evaluate((key) => localStorage.getItem(key), ERASE_MARK);

/** Quantas escritas esperam envio na fila da conta. */
const queued = (page: Page, account: string) =>
  page.evaluate(
    (name) =>
      new Promise<number>((resolve, reject) => {
        const open = indexedDB.open(name);
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const request = open.result.transaction('outbox').objectStore('outbox').count();
          request.onsuccess = () => {
            open.result.close();
            resolve(request.result);
          };
        };
      }),
    `uniover-offline-${account}`,
  );

/** A convidada entra e grava uma medida que o servidor não recebe. */
async function guestWithUnsentMeasure(page: Page) {
  await page.goto('/entrar');
  await signIn(page, GUEST);
  server.offline = true;
  await saveMeasure(page, GUEST_ID);
  await expect.poll(() => queued(page, GUEST_ID)).toBeGreaterThan(0);
  await openProfile(page);
}

test('a guest leaves nothing behind, and the other account of the browser keeps its data', async ({
  page,
}) => {
  await page.goto('/entrar');
  await signIn(page, OWNER);
  await saveMeasure(page, OWNER_ID);
  await expect.poll(() => queued(page, OWNER_ID)).toBe(0);
  await openProfile(page);
  await expect(choice(page)).not.toBeChecked();
  await leaveButton(page).click();

  await signIn(page, GUEST);
  await saveMeasure(page, GUEST_ID);
  await expect.poll(() => queued(page, GUEST_ID)).toBe(0);
  expect((await stored(page, GUEST_ID)).databases.length).toBeGreaterThan(0);
  await openProfile(page);
  await expect(choice(page)).toBeChecked();
  await leaveButton(page).click();
  await expect(page).toHaveURL(/\/entrar$/);

  await expect.poll(() => stored(page, GUEST_ID)).toEqual(NOTHING);
  // A marca sai depois da conferência final, e nada voltou até lá.
  await expect.poll(() => mark(page), { timeout: 15_000 }).toBeNull();
  expect(await stored(page, GUEST_ID)).toEqual(NOTHING);

  // O dono saiu sem apagar: a medida dele ainda está aqui, mesmo com o servidor fora do ar.
  expect(await countRows(page, 'bodyEntries', OWNER_ID)).toBe(1);
  server.offline = true;
  await signIn(page, OWNER);
  await goInApp(page, '/treino/corpo');
  await expect(page.locator('app-training-page')).toBeVisible();
  expect(await countRows(page, 'bodyEntries', OWNER_ID)).toBe(1);
});

test('the install sheet never covers the way out of the second account', async ({ page }) => {
  await page.clock.install();
  await page.goto('/entrar');
  await signIn(page, OWNER);
  await openProfile(page);
  await leaveButton(page).click();

  await expect(page).toHaveURL(/\/entrar$/);
  const answered = page.waitForResponse((response) => response.url().endsWith('/me/install-hint'));
  await signIn(page, GUEST);
  await answered;
  await openProfile(page);
  // Mais que o prazo da folha (3 s) e que uma nova tentativa dela: num executor lento este tempo passa de verdade.
  await page.clock.runFor(10_000);
  await expect(page.getByRole('dialog', { name: 'Atalho na Tela de Início' })).toHaveCount(0);
  await leaveButton(page).click();
  await expect(page).toHaveURL(/\/entrar$/);
});

test('unsent changes are announced first: cancel, then leave without erasing', async ({ page }) => {
  await guestWithUnsentMeasure(page);
  const before = await stored(page, GUEST_ID);
  await leaveButton(page).click();
  await expect(lossSheet(page)).toContainText(
    'Só neste aparelho: 1 alteração não enviada. Se você apagar, não dá para recuperar.',
  );
  await lossSheet(page).getByRole('button', { name: 'Cancelar' }).click();
  await expect(lossSheet(page)).toHaveCount(0);
  await expect(leaveButton(page)).toBeFocused();
  await expect(page).toHaveURL(/\/ajustes\/perfil$/);

  await leaveButton(page).click();
  await lossSheet(page).getByRole('button', { name: 'Sair sem Apagar' }).click();
  await expect(page).toHaveURL(/\/entrar$/);
  expect((await stored(page, GUEST_ID)).databases).toEqual(before.databases);
  expect(await queued(page, GUEST_ID)).toBe(1);
  expect(await mark(page)).toBeNull();
});

test('a photo that exists only here is announced first: leaving keeps it, erasing removes it', async ({
  page,
}) => {
  await page.goto('/entrar');
  await signIn(page, GUEST);
  await savePhoto(page, GUEST_ID);
  await openProfile(page);
  await expect(choice(page)).toBeChecked();
  await leaveButton(page).click();
  await expect(lossSheet(page)).toContainText('Só neste aparelho: 1 foto.');
  const keep = lossSheet(page).getByRole('button', { name: 'Sair sem Apagar' });
  await expect(keep).toBeFocused();
  await keep.click();
  await expect(page).toHaveURL(/\/entrar$/);
  expect(await countRows(page, 'photos', GUEST_ID)).toBe(1);
  expect(await mark(page)).toBeNull();

  await signIn(page, GUEST);
  await openProfile(page);
  await leaveButton(page).click();
  await lossSheet(page).getByRole('button', { name: 'Apagar e Sair' }).click();
  await expect(page).toHaveURL(/\/entrar$/);
  await expect.poll(() => stored(page, GUEST_ID)).toEqual(NOTHING);
});

test('without a connection it still erases, and the next account opens normally', async ({
  page,
}) => {
  await guestWithUnsentMeasure(page);
  identity.offline = true;
  await leaveButton(page).click();
  await lossSheet(page).getByRole('button', { name: 'Apagar e Sair' }).click();
  await expect(page).toHaveURL(/\/entrar$/);
  await expect.poll(() => stored(page, GUEST_ID)).toEqual(NOTHING);

  identity.offline = false;
  server.offline = false;
  await signIn(page, OWNER);
  await saveMeasure(page, OWNER_ID);
  expect(await stored(page, GUEST_ID)).toEqual(NOTHING);
});

test('with two tabs, the other one leaves too and a database it holds goes at the next opening', async ({
  page,
  context,
}) => {
  await page.goto('/entrar');
  await signIn(page, GUEST);
  await saveMeasure(page, GUEST_ID);
  await expect.poll(() => queued(page, GUEST_ID)).toBe(0);
  const other = await context.newPage();
  await other.goto('/ajustes/perfil');
  await expect(leaveButton(other)).toBeVisible();
  const held = `uniover-training-${GUEST_ID}`;
  // Uma conexão que não se fecha quando o navegador avisa: é como fica uma aba congelada.
  await other.evaluate(
    (name) =>
      new Promise<void>((resolve) => {
        const open = indexedDB.open(name);
        open.onsuccess = () => {
          (window as unknown as { held: IDBDatabase }).held = open.result;
          resolve();
        };
      }),
    held,
  );

  await openProfile(page);
  await leaveButton(page).click();
  await expect(page).toHaveURL(/\/entrar$/);
  await expect(other).toHaveURL(/\/entrar/);
  await expect.poll(() => mark(page), { timeout: 20_000 }).toBe(JSON.stringify([held]));

  await other.close();
  await page.reload();
  await expect.poll(() => mark(page)).toBeNull();
  expect(await stored(page, GUEST_ID)).toEqual(NOTHING);
});

test('a session the server ended erases nothing', async ({ page }) => {
  await page.goto('/entrar');
  await signIn(page, GUEST);
  await saveMeasure(page, GUEST_ID);
  identity.loggedIn = false;
  await page.goto('/ajustes/perfil');
  await expect(page).toHaveURL(/\/entrar/);
  expect(await countRows(page, 'bodyEntries', GUEST_ID)).toBe(1);
  expect(await mark(page)).toBeNull();
});

for (const width of [390, 320]) {
  test(`the choice and the sheet fit and are reachable at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 664 });
    await guestWithUnsentMeasure(page);
    const box = await page.locator('.erase-choice').boundingBox();
    expect(box!.height).toBeGreaterThanOrEqual(44);
    await expectNoHorizontalScroll(page);
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);

    await leaveButton(page).click();
    const sheet = lossSheet(page);
    await expect(sheet).toBeVisible();
    expect(await sheet.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
    for (const button of await sheet.getByRole('button').all()) {
      await expect(button).toBeInViewport({ ratio: 1 });
      expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    }
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);

    // O foco passa pela folha e nunca chega à página de trás (entre uma volta e outra ele pode sair para o navegador).
    for (let step = 0; step < 6; step++) {
      await page.keyboard.press('Tab');
      expect(
        await sheet.evaluate(
          (el) => el.contains(document.activeElement) || document.activeElement === document.body,
        ),
      ).toBe(true);
    }
    await page.keyboard.press('Escape');
    await expect(sheet).toHaveCount(0);
    await expect(leaveButton(page)).toBeFocused();
  });
}
