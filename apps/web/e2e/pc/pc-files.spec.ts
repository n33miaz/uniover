import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { GUEST, type IdentityMock, mockIdentityApi } from '../auth/identity-mock';
import { expect, expectNoHorizontalScroll, screenshot, test } from '../fixtures';
import { expectNoA11yViolations, settle, smallTargets } from '../screens/screen-helpers';
import { installFakeEventSource, mockTvApi } from '../tv/tv-mock';
import { type FilesPc, installFilesPc } from './files-fake';
import { type PcMock, mockPcApi } from './pc-mock';
import { dropRtc, installFakeRtc } from './rtc-fake';

// The API is mocked by the Playwright routes, which do not see what goes through the service worker.
test.use({ serviceWorkers: 'block' });

const SHOTS = process.env['PC_SHOTS'] ?? 'test-results';
const MB = 1024 * 1024;
const SENT = 'Enviado para Downloads > uniover.';

let identity: IdentityMock;
let pc: PcMock;
let files: FilesPc;

test.beforeEach(async ({ context, page }) => {
  identity = await mockIdentityApi(context);
  identity.loggedIn = true;
  pc = await mockPcApi(context, identity);
  pc.status = {
    ...pc.status,
    capabilities: ['pc.rtc.v1', 'pc.clipboard.v1', 'pc.clipboard.read.v1', 'pc.files.v1'],
  };
  await mockTvApi(context, identity);
  await installFakeEventSource(page);
  await installFakeRtc(page);
  files = await installFilesPc(page, pc);
});

async function openSheet(page: Page) {
  await page.locator('app-pc-bottom-keys [data-key="clipboard"]').click();
  const sheet = page.getByRole('dialog', { name: 'Área de Transferência' });
  await expect(sheet.getByRole('heading', { name: 'Arquivos' })).toBeVisible();
  return sheet;
}
async function open(page: Page) {
  await page.goto('/pc');
  await expect(page.locator('.head .status')).toHaveAttribute('data-transport', 'direct');
  return openSheet(page);
}
const file = (name: string, size: number, fill = 'a') => ({
  name,
  mimeType: 'text/plain',
  buffer: Buffer.alloc(size, fill),
});
const pick = (page: Page, ...picked: ReturnType<typeof file>[]) =>
  page.locator('app-pc-files-section input[type="file"]').setInputFiles(picked);
const calls = (path: string) => pc.requests.filter((request) => request.path === path);
const names = (path: string) => calls(path).map(({ body }) => body?.['name']);

test('sends two files, one after the other, and the bytes never go through the API', async ({
  page,
}) => {
  const sheet = await open(page);
  // Nothing about files is asked of the PC before the person wants it.
  expect(pc.requests.filter(({ path }) => path.startsWith('/files/'))).toEqual([]);
  await pick(page, file('um.txt', 3 * MB + 5), file('dois.txt', 7));
  await expect(sheet.getByText(SENT)).toBeVisible();
  expect(names('/files/put')).toEqual(['um.txt', 'dois.txt']);
  expect(calls('/files/roots')).toHaveLength(1);
  const offers = calls('/rtc/offer').filter(({ body }) => body?.['parentSessionId']);
  expect(offers.map(({ body }) => body?.['scopes'])).toEqual([['files']]);

  await sheet.getByRole('button', { name: 'Arquivos Recebidos' }).click();
  await expect(sheet.locator('.inbox .name')).toHaveText(['dois.txt', 'um.txt']);
  await expect(sheet.locator('.inbox .size')).toHaveText(['7 B', '3 MB']);
});

test('brings a file from the PC and hands it to the phone', async ({ page }) => {
  files.folder.push({ name: 'relatorio.bin', size: 2 * MB + 9, fill: 'z' });
  const sheet = await open(page);
  await sheet.getByRole('button', { name: 'Arquivos Recebidos' }).click();
  const download = page.waitForEvent('download');
  await sheet.getByRole('button', { name: 'Trazer para o Celular: relatorio.bin' }).click();
  const saved = await download;
  expect(saved.suggestedFilename()).toBe('relatorio.bin');
  const chunks: Buffer[] = [];
  for await (const chunk of await saved.createReadStream()) chunks.push(chunk as Buffer);
  expect(Buffer.concat(chunks).equals(Buffer.alloc(2 * MB + 9, 'z'))).toBe(true);
});

test('a cut goes on from the block the PC has, with the sheet closed in between', async ({
  page,
}) => {
  const sheet = await open(page);
  await files.cutAt(page, 2 * MB);
  await files.hold(page);
  await pick(page, file('grande.bin', 4 * MB));
  await expect(sheet.locator('.progress')).toContainText('grande.bin');
  await page.keyboard.press('Escape');
  await expect(sheet).toBeHidden();
  await files.resume(page);
  await expect.poll(() => names('/files/put')).toEqual(['grande.bin', 'grande.bin']);
  const again = await openSheet(page);
  await expect(again.getByText(SENT)).toBeVisible();
  const [first, second] = calls('/files/put').map(({ body }) => body?.['transferId']);
  expect(second).toBe(first);
});

test('with the network gone it says so, keeps the row, and cancels', async ({ page }) => {
  const sheet = await open(page);
  await files.hold(page);
  await pick(page, file('a.bin', 2 * MB), file('b.bin', 1));
  await expect(sheet.locator('.progress')).toHaveText(/a\.bin\s*· 0% · 1 de 2/);
  await dropRtc(page);
  await expect(sheet.getByText('A conexão caiu. Continua de onde parou.')).toBeVisible();
  await sheet.getByRole('button', { name: 'Cancelar' }).click();
  await expect(sheet.locator('.progress')).toHaveCount(0);
  await expect.poll(() => calls('/files/cancel').length).toBe(1);
  expect(names('/files/put')).toEqual(['a.bin']);
});

test('waits for the yes on the PC, and tells the no', async ({ page }) => {
  const sheet = await open(page);
  files.failure = { status: 403, kind: 'pc-device-pending' };
  await pick(page, file('a.txt', 5));
  await expect(sheet.getByText('Aceite no PC para continuar.')).toBeVisible();
  await expect(sheet.getByRole('button', { name: 'Enviar Arquivos ao PC' })).toHaveCount(0);
  files.failure = { status: 403, kind: 'pc-device-denied' };
  await sheet.getByRole('button', { name: 'Tentar de Novo' }).click();
  await expect(sheet.getByText('Alguém respondeu Não no PC.')).toBeVisible();
  await expect(sheet.locator('.progress')).toHaveCount(0);
  await expect(sheet.getByRole('button', { name: 'Tentar de Novo' })).toHaveCount(0);
  expect(names('/files/put')).toEqual([]);
});

test('asks before sending more than 20 files', async ({ page }) => {
  const sheet = await open(page);
  const many = Array.from({ length: 21 }, (_, index) => file(`${index}.txt`, 1));
  await pick(page, ...many);
  const confirm = page.getByRole('dialog', { name: 'Enviar 21 Arquivos ao PC?' });
  await expect(confirm).toBeVisible();
  await confirm.getByRole('button', { name: 'Cancelar' }).click();
  await expect(confirm).toHaveCount(0);
  // A closed dialog has no role any more, but its element leaves with the next render: a pick set by code before that would
  // reuse it, closed. A person has to go through the file picker of the phone first.
  await expect(page.locator('app-pc-confirm-sheet')).toHaveCount(0);
  await expect(sheet).toBeVisible();
  expect(names('/files/put')).toEqual([]);

  await pick(page, ...many);
  await confirm.getByRole('button', { name: 'Enviar' }).click();
  await expect(sheet.getByText(SENT)).toBeVisible();
  expect(names('/files/put')).toHaveLength(21);
});

test('leaving the PC control with a file on the way asks once', async ({ page }) => {
  const sheet = await open(page);
  await files.hold(page);
  await pick(page, file('a.bin', 2 * MB));
  await expect(sheet.locator('.progress')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(sheet).toBeHidden();
  const question = page.getByRole('dialog', { name: 'Sair do Controle do PC?' });

  await page.getByRole('link', { name: 'Voltar ao Início' }).click();
  await expect(question).toBeVisible();
  await question.getByRole('button', { name: 'Cancelar' }).click();
  await expect(question).toHaveCount(0);
  await expect(page).toHaveURL(/\/pc\/?$/);

  await page.getByRole('link', { name: 'Voltar ao Início' }).click();
  await question.getByRole('button', { name: 'Sair' }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect.poll(() => calls('/files/cancel').length).toBe(1);
});

test('without the permission there is one line and no button', async ({ page }) => {
  identity.role = 'guest';
  identity.guests.push({
    ...GUEST,
    id: '00000000-0000-4000-8000-000000000051',
    createdAt: '2026-10-19T15:00:00Z',
    disabledAt: null,
    permissions: ['module:pc'],
  });
  const sheet = await open(page);
  const card = sheet.locator('app-pc-files-section');
  await expect(card).toContainText('Sua conta não tem permissão para arquivos.');
  await expect(card.getByRole('button')).toHaveCount(0);
});

test('a PC that does not declare the files shows nothing about them, and loads nothing', async ({
  page,
}) => {
  pc.status = { ...pc.status, capabilities: ['pc.rtc.v1', 'pc.clipboard.v1'] };
  await page.goto('/pc');
  await page.locator('app-pc-bottom-keys [data-key="clipboard"]').click();
  await expect(page.getByRole('heading', { name: 'Texto' })).toBeVisible();
  await expect(page.locator('app-pc-files-section')).toHaveCount(0);
});

const SIZES = [
  { width: 390, height: 664 },
  { width: 360, height: 740 },
] as const;
for (const viewport of SIZES) {
  for (const colorScheme of ['light', 'dark'] as const) {
    const label = `${viewport.width}x${viewport.height} ${colorScheme}`;
    test(`fits, can be touched and read at rest, closed, sending and cut (${label})`, async ({
      page,
    }, info) => {
      await page.setViewportSize(viewport);
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
      files.folder.push(
        { name: 'Um nome bem comprido de um relatório da casa (2).pdf', size: 3 * MB, fill: 'a' },
        { name: 'filme.mp4', size: 900 * MB, fill: 'a' },
      );
      const sheet = await open(page);
      const card = sheet.locator('app-pc-files-section');
      async function look(state: string) {
        await settle(page);
        await card.evaluate((element) => element.scrollIntoView({ block: 'end' }));
        await expectNoHorizontalScroll(page);
        expect(await smallTargets(page)).toEqual([]);
        await expectNoA11yViolations(page);
        const name = `pc-arquivos-${state}-${info.project.name}-${viewport.width}-${colorScheme}`;
        await screenshot(page, join(SHOTS, `${name}.png`));
      }
      await look('parado');
      await card.getByRole('button', { name: 'Arquivos Recebidos' }).click();
      await expect(card.getByText('Passa do limite de 200 MB.')).toBeVisible();
      await look('recebidos');
      // A long name gives way: the size and the button stay whole inside the card.
      const { right } = await card
        .locator('.card')
        .evaluate((node) => node.getBoundingClientRect().toJSON());
      for (const part of await card.locator('.inbox .size, .inbox button').all()) {
        const box = (await part.boundingBox())!;
        expect(box.x + box.width).toBeLessThan(right);
      }

      files.failure = {
        status: 409,
        kind: 'pc-files-refused',
        extra: { reason: 'unsupported' },
      };
      await files.hold(page);
      await pick(page, file('Fotos da viagem de fim de ano com a turma.jpg', 2 * MB), file('b', 1));
      await expect(card.getByText('Ligue os arquivos no programa do PC para usar.')).toBeVisible();
      await look('fechado');
      await card.getByRole('button', { name: 'Tentar de Novo' }).click();
      await expect(card.locator('.progress')).toContainText('0% · 1 de 2');
      await expect(card.getByRole('button', { name: 'Enviar Arquivos ao PC' })).toBeVisible();
      await look('enviando');
      await dropRtc(page);
      await expect(card.getByText('A conexão caiu.')).toBeVisible();
      await look('corte');
    });
  }
}
