import type { BrowserContext, Page } from '@playwright/test';
import { mockIdentityApi } from './auth/identity-mock';
import { expect, test } from './fixtures';
import { installFilesPc } from './pc/files-fake';
import { mockPcApi } from './pc/pc-mock';
import { installFakeRtc } from './pc/rtc-fake';
import { mockAuditApi } from './settings/audit-mock';
import { installFakeEventSource, mockTvApi } from './tv/tv-mock';

test.use({
  serviceWorkers: 'block',
  userAgent:
    'Mozilla/5.0 (Linux; Android 14; SM-S711B; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/126.0.0.0 Mobile Safari/537.36 UniOverApp/1.0.0',
});

interface SavedFile {
  name: string;
  mimeType: string;
  base64: string;
}

test('the audit export goes to the app inside the shell', async ({ context, page }) => {
  test.skip(test.info().project.name !== 's23-fe', 'the app shell is an Android WebView');
  const identity = await mockIdentityApi(context);
  identity.loggedIn = true;
  await mockTvApi(context, identity);
  const audit = await mockAuditApi(context, identity);
  audit.items = [
    {
      id: '00000000-0000-4000-8000-0000000000e1',
      module: 'identity',
      action: 'login_succeeded',
      outcome: 'success',
      occurredAt: new Date().toISOString(),
      actor: { id: 'u1', displayName: 'Dono da Casa' },
      target: null,
      targetAccount: null,
      detail: null,
      ip: null,
      userAgent: null,
    },
  ];
  await installFakeEventSource(page);
  const saved: SavedFile[] = [];
  await page.exposeFunction('recordSave', (file: SavedFile) => void saved.push(file));
  await page.addInitScript(() => {
    const host = window as unknown as {
      Capacitor: unknown;
      recordSave: (file: unknown) => Promise<void>;
    };
    host.Capacitor = {
      Plugins: { UniOverFiles: { save: (file: unknown) => host.recordSave(file) } },
    };
  });
  let browserDownloads = 0;
  page.on('download', () => browserDownloads++);

  await page.goto('/ajustes/auditoria');
  await page.getByRole('button', { name: 'Exportar CSV' }).click();

  await expect.poll(() => saved.length).toBe(1);
  expect(saved[0].name).toMatch(/\.csv$/);
  expect(saved[0].mimeType).toContain('text/csv');
  expect(Buffer.from(saved[0].base64, 'base64').length).toBeGreaterThan(0);
  expect(browserDownloads).toBe(0);
});

const MB = 1024 * 1024;

interface PhoneFile {
  readonly name: string;
  readonly mimeType: string;
  readonly size: number;
  bytes: number;
  pieces: number;
  whole: boolean;
}
/** The app of the page, in memory. `refuse`: the next piece ends the save with this code, once. */
interface Phone {
  readonly files: PhoneFile[];
  refuse: string | null;
}
type PhoneWindow = Window & { __phone: Phone };

/** The Transfer sheet inside an app that saves in pieces, with one PDF in the folder of the PC. */
async function openFiles(context: BrowserContext, page: Page) {
  const identity = await mockIdentityApi(context);
  identity.loggedIn = true;
  const pc = await mockPcApi(context, identity);
  const capabilities = ['pc.rtc.v1', 'pc.clipboard.v1', 'pc.clipboard.read.v1', 'pc.files.v1'];
  pc.status = { ...pc.status, capabilities };
  await mockTvApi(context, identity);
  await installFakeEventSource(page);
  await installFakeRtc(page);
  const { folder } = await installFilesPc(page, pc);
  folder.push({ name: 'relatorio.pdf', size: 2 * MB + 9, fill: 'z' });
  await page.addInitScript(() => {
    const phone: Phone = { files: [], refuse: null };
    const refusal = (code: string) => Object.assign(new Error(code), { code });
    let open: PhoneFile | null = null;
    const end = (code: string) => {
      if (open) phone.files.splice(phone.files.indexOf(open), 1);
      open = null;
      return refusal(code);
    };
    const UniOverFiles = {
      save: () => Promise.reject(refusal('unused')),
      begin: async (file: { name: string; mimeType: string; size: number }) => {
        if (open) throw refusal('busy');
        open = { ...file, bytes: 0, pieces: 0, whole: false };
        phone.files.push(open);
        return { id: 'one' };
      },
      append: async ({ index, base64 }: { index: number; base64: string }) => {
        const { refuse } = phone;
        phone.refuse = null;
        if (refuse) throw end(refuse);
        if (!open || index !== open.pieces) throw end('broken');
        if (!/^z+$/.test(atob(base64))) throw end('broken');
        open.pieces++;
        open.bytes += atob(base64).length;
      },
      finish: async () => {
        if (!open || open.bytes !== open.size) throw end('broken');
        open.whole = true;
        open = null;
      },
      cancel: async () => void end('cancelled'),
    };
    Object.assign(window, { __phone: phone, Capacitor: { Plugins: { UniOverFiles } } });
  });

  await page.goto('/pc');
  await expect(page.locator('.head .status')).toHaveAttribute('data-transport', 'direct');
  await page.locator('app-pc-bottom-keys [data-key="clipboard"]').click();
  const sheet = page.getByRole('dialog', { name: 'Área de transferência' });
  await sheet.getByRole('button', { name: 'Arquivos Recebidos' }).click();
  const gets = () =>
    pc.requests.filter(({ path }) => path === '/files/get').map(({ body }) => body);
  return { sheet, gets };
}
const phoneFiles = (page: Page) =>
  page.evaluate(() => (window as unknown as PhoneWindow).__phone.files);
const SAVED = {
  name: 'relatorio.pdf',
  mimeType: 'application/pdf',
  size: 2 * MB + 9,
  bytes: 2 * MB + 9,
  pieces: 3,
  whole: true,
};

test('a PDF of the PC is saved by the app in pieces', async ({ context, page }) => {
  test.skip(test.info().project.name !== 's23-fe', 'the app shell is an Android WebView');
  let browserDownloads = 0;
  page.on('download', () => browserDownloads++);
  const { sheet } = await openFiles(context, page);
  await sheet.getByRole('button', { name: 'Trazer para o Celular: relatorio.pdf' }).click();
  await expect.poll(() => phoneFiles(page)).toEqual([SAVED]);
  await expect(sheet.locator('.progress')).toHaveCount(0);
  await expect(sheet.getByRole('alert')).toHaveCount(0);
  expect(browserDownloads).toBe(0);
});

test('a PDF the app refuses is told, and trying again does not ask the PC for it', async ({
  context,
  page,
}) => {
  test.skip(test.info().project.name !== 's23-fe', 'the app shell is an Android WebView');
  const { sheet, gets } = await openFiles(context, page);
  // A request below the size asks for bytes; at the size it says that the phone has the whole file.
  const asks = () => gets().filter((body) => Number(body?.['offset']) < SAVED.size);
  const confirmations = () => gets().filter((body) => Number(body?.['offset']) >= SAVED.size);
  await page.evaluate(() => {
    (window as unknown as PhoneWindow).__phone.refuse = 'full';
  });
  await sheet.getByRole('button', { name: 'Trazer para o Celular: relatorio.pdf' }).click();
  await expect(sheet.getByText('Falta espaço no celular.')).toBeVisible();
  await expect(sheet.locator('.progress')).toContainText('Salvando relatorio.pdf');
  expect(await phoneFiles(page)).toEqual([]);

  expect(confirmations()).toEqual([]);

  const asked = asks().length;
  await sheet.getByRole('button', { name: 'Tentar de Novo' }).click();
  await expect.poll(() => phoneFiles(page)).toEqual([SAVED]);
  await expect(sheet.getByText('Falta espaço no celular.')).toHaveCount(0);
  await expect(sheet.locator('.progress')).toHaveCount(0);
  await expect.poll(() => confirmations().length).toBe(1);
  expect(confirmations()).toEqual([
    expect.objectContaining({ transferId: gets()[0]?.['transferId'], offset: SAVED.size }),
  ]);
  expect(asks().length).toBe(asked);
});

test('the picker of the app offers any type and more than one file', async ({ context, page }) => {
  test.skip(test.info().project.name !== 's23-fe', 'the app shell is an Android WebView');
  const { sheet } = await openFiles(context, page);
  const chooser = page.waitForEvent('filechooser');
  await sheet.getByRole('button', { name: 'Enviar Arquivos ao PC' }).click();
  const picker = await chooser;
  expect(picker.isMultiple()).toBe(true);
  // Without `accept`, Android opens its picker for every type.
  expect(await picker.element().getAttribute('accept')).toBeNull();
});
