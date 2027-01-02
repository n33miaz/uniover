import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { type IdentityMock, mockIdentityApi } from '../auth/identity-mock';
import { expect, expectNoHorizontalScroll, screenshot, test } from '../fixtures';
import { expectNoA11yViolations, settle, smallTargets } from '../screens/screen-helpers';
import { installFakeEventSource, mockTvApi } from '../tv/tv-mock';
import { type FilesPc, installFilesPc } from './files-fake';
import { type PcFailure, type PcMock, type PcRequest, mockPcApi } from './pc-mock';
import { installFakeRtc } from './rtc-fake';

// The API is mocked by the Playwright routes, which do not see what goes through the service worker.
test.use({ serviceWorkers: 'block' });

const SHOTS = process.env['PC_SHOTS'] ?? 'test-results';
const PAGE = '/pc/arquivos';
const PAGE_ITEMS = 100;
const MB = 1024 * 1024;

interface Item {
  name: string;
  kind: 'file' | 'folder';
  size: number;
  onPc: boolean;
  modifiedAt: string;
}
interface Place {
  readonly root: string;
  readonly path: readonly string[];
}
interface Change {
  readonly changeId: string;
  readonly kind: 'folder' | 'rename' | 'move' | 'copy' | 'recycle';
  readonly folder: Place;
  readonly names?: readonly string[];
  readonly newName?: string;
  readonly to?: Place;
  readonly conflict?: string;
}

const file = (name: string, size = 7): Item => ({
  name,
  kind: 'file',
  size,
  onPc: true,
  modifiedAt: '2026-12-01T12:00:00Z',
});
const folder = (name: string): Item => ({ ...file(name, 0), kind: 'folder' });
const at = ({ root, path }: Place) => [root, ...path].join('/');

/** The folders of the PC, which really change, over the transfers of `files-fake.ts`. */
class FoldersPc {
  roots = [
    { id: 'inbox', label: 'Arquivos recebidos' },
    { id: 'docs', label: 'Documentos' },
  ];
  readonly items = new Map<string, Item[]>();
  readonly changes: Change[] = [];
  /** The next changes answer this, and the PC does them all the same when `done`. */
  readonly answers: { readonly failure: PcFailure; readonly done?: boolean }[] = [];
  /** The next lists answer this. */
  readonly listFailures: PcFailure[] = [];
  private readonly ran = new Set<string>();
  private readonly sent: { readonly to: string; readonly name: string }[] = [];

  constructor(
    pc: PcMock,
    private readonly files: FilesPc,
  ) {
    const bytes = pc.files!;
    pc.files = async (request) => {
      const body = request.body as unknown as Change & { cursor?: string; name: string };
      switch (request.path) {
        case '/files/roots':
          return { roots: this.roots, at: '' };
        case '/files/list':
          return this.listFailures.shift() ?? (await this.list(body.folder, body.cursor, bytes));
        case '/files/change':
          return this.change(body);
        case '/files/put':
          this.sent.push({ to: at(body.folder), name: body.name });
          break;
        case '/files/get': {
          const found = this.of(body.folder).find(({ name }) => name === body.name)!;
          if (!files.folder.some(({ name }) => name === found.name)) {
            files.folder.push({ name: found.name, size: found.size, fill: found.name[0] });
          }
        }
      }
      return bytes(request);
    };
  }

  names(place: string): string[] {
    return (this.items.get(place) ?? []).map(({ name }) => name);
  }

  private of(place: Place): Item[] {
    const key = at(place);
    if (!this.items.has(key)) this.items.set(key, []);
    return this.items.get(key)!;
  }

  private async list(
    place: Place,
    cursor: string | undefined,
    bytes: (request: PcRequest) => Promise<unknown>,
  ) {
    // Takes in what arrived whole.
    await bytes({ method: 'POST', path: '/files/list', body: { folder: place }, pcId: null });
    const items = this.of(place);
    for (const { to, name } of this.sent) {
      const whole = this.files.folder.find((other) => other.name === name);
      if (to === at(place) && whole && !items.some((item) => item.name === name)) {
        items.push(file(name, whole.size));
      }
    }
    const from = Number(cursor ?? 0);
    const next = from + PAGE_ITEMS;
    return {
      folder: place,
      at: '',
      items: items.slice(from, next),
      ...(next < items.length ? { cursor: String(next) } : {}),
    };
  }

  private change(change: Change): PcFailure | null {
    this.changes.push(change);
    const answer = this.answers.shift();
    if (answer && !answer.done) return answer.failure;
    // The same id never runs twice.
    const refused = this.ran.has(change.changeId) ? null : this.run(change);
    this.ran.add(change.changeId);
    return refused ?? answer?.failure ?? null;
  }

  private run({ kind, folder: from, names = [], newName, to, conflict }: Change): PcFailure | null {
    const items = this.of(from);
    const exists: PcFailure = {
      status: 409,
      kind: 'pc-files-refused',
      extra: { reason: 'exists' },
    };
    const taken = (list: Item[], name: string) => list.some((item) => item.name === name);
    if (kind === 'folder') {
      if (taken(items, newName!)) return exists;
      items.unshift(folder(newName!));
      return null;
    }
    const picked = items.filter(({ name }) => names.includes(name));
    if (kind === 'rename') {
      if (taken(items, newName!)) return exists;
      picked[0].name = newName!;
      return null;
    }
    if (kind !== 'recycle') {
      const target = this.of(to!);
      if (conflict === 'refuse' && picked.some(({ name }) => taken(target, name))) return exists;
      for (const item of picked) {
        const index = target.findIndex(({ name }) => name === item.name);
        if (index < 0) target.push({ ...item });
        else if (conflict === 'replace') target[index] = { ...item };
        else target.push({ ...item, name: item.name.replace(/(\.\w+)?$/, ' (2)$1') });
      }
    }
    if (kind !== 'copy') {
      this.items.set(
        at(from),
        items.filter((item) => !picked.includes(item)),
      );
    }
    return null;
  }
}

let identity: IdentityMock;
let pc: PcMock;
let files: FilesPc;
let folders: FoldersPc;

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
  folders = new FoldersPc(pc, files);
  folders.items.set('docs', [
    folder('Fotos'),
    folder('Notas'),
    file('conta.pdf', 3 * MB),
    file('lista.txt', 12),
  ]);
  folders.items.set('docs/Fotos', [file('praia.jpg', 2 * MB)]);
});

const row = (page: Page, name: string) =>
  page
    .locator('app-pc-files-list button.ui-row')
    .filter({ has: page.locator('.name').getByText(name, { exact: true }) });
const rowNames = (page: Page) => page.locator('app-pc-files-list .name');
const here = (page: Page) => page.locator('nav [aria-current="page"]');
const bar = (page: Page) => page.locator('app-pc-files-bar');
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });

async function open(page: Page, ...path: string[]) {
  await page.goto('/pc');
  // Left while still starting, the page rewrites its history entry to the home, and back goes there.
  await expect(page.locator('.head .status')).toHaveAttribute('data-transport', 'direct');
  await page.evaluate(() => document.fonts.ready);
  await page.goto(PAGE);
  await expect(here(page)).toHaveText('PC');
  for (const name of path) await enter(page, name);
}
async function enter(page: Page, name: string) {
  await row(page, name).click();
  await expect(here(page)).toHaveText(name);
}
/** Selects the items, the first one through the button. */
async function select(page: Page, ...names: string[]) {
  await button(page, 'Selecionar').click();
  for (const name of names) await row(page, name).click();
}

test('the entrance shows only after the PC tells it has more folders, and opens the page', async ({
  page,
}) => {
  await page.goto('/pc');
  await expect(page.locator('.head .status')).toHaveAttribute('data-transport', 'direct');
  await page.locator('app-pc-bottom-keys [data-key="clipboard"]').click();
  const sheet = page.getByRole('dialog', { name: 'Área de Transferência' });
  const entrance = sheet.getByRole('button', { name: 'Gerenciar Arquivos' });
  await expect(sheet.getByRole('button', { name: 'Arquivos Recebidos' })).toBeVisible();
  await expect(entrance).toHaveCount(0);
  // Nothing about files is asked of the PC before the person wants it.
  expect(pc.requests.filter(({ path }) => path.startsWith('/files/'))).toEqual([]);
  await sheet.getByRole('button', { name: 'Arquivos Recebidos' }).click();
  await entrance.click();
  await expect(page).toHaveURL(new RegExp(`${PAGE}$`));
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Arquivos do PC' })).toBeVisible();
  await expect(rowNames(page)).toHaveText(['Arquivos recebidos', 'Documentos']);
});

test('with only the received files there is no entrance', async ({ page }) => {
  folders.roots = [folders.roots[0]];
  await page.goto('/pc');
  await expect(page.locator('.head .status')).toHaveAttribute('data-transport', 'direct');
  await page.locator('app-pc-bottom-keys [data-key="clipboard"]').click();
  const sheet = page.getByRole('dialog', { name: 'Área de Transferência' });
  await sheet.getByRole('button', { name: 'Arquivos Recebidos' }).click();
  await expect(sheet.getByText('Nenhum arquivo recebido ainda.')).toBeVisible();
  await expect.poll(() => pc.requests.some(({ path }) => path === '/files/roots')).toBe(true);
  await expect(sheet.getByRole('button', { name: 'Gerenciar Arquivos' })).toHaveCount(0);
});

test('walks down, and the back gesture goes up one folder before it leaves', async ({ page }) => {
  await open(page, 'Documentos', 'Fotos');
  await expect(rowNames(page)).toHaveText(['praia.jpg']);
  // The folder on show is private: it is in neither the address nor what the browser keeps.
  await expect(page).toHaveURL(new RegExp(`${PAGE}$`));
  const kept = await page.evaluate(() =>
    JSON.stringify([history.state, { ...localStorage }, { ...sessionStorage }]),
  );
  expect(kept).not.toMatch(/Fotos|Documentos/);
  await page.goBack();
  await expect(here(page)).toHaveText('Documentos');
  await expect(row(page, 'Fotos')).toBeFocused();
  await page.goBack();
  await expect(here(page)).toHaveText('PC');
  await page.goBack();
  await expect(page).toHaveURL(/\/pc\/?$/);

  // Opened again, it starts at the roots; what is behind of the visit before is passed over.
  await page.goForward();
  await expect(here(page)).toHaveText('PC');
});

test('a reload starts at the roots, and one back leaves', async ({ page }) => {
  await open(page, 'Documentos', 'Fotos');
  await page.reload();
  await expect(here(page)).toHaveText('PC');
  await expect(row(page, 'Documentos')).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(/\/pc\/?$/);
});

test('a long folder comes in pages as its end gets near, and keeps its place', async ({ page }) => {
  const many = Array.from({ length: 230 }, (_, index) =>
    file(`${String(index).padStart(3, '0')}.txt`),
  );
  folders.items.set('docs', [folder('Fotos'), ...many]);
  await open(page, 'Documentos');
  await expect(rowNames(page)).toHaveCount(100);
  await row(page, '095.txt').scrollIntoViewIfNeeded();
  await expect(rowNames(page)).toHaveCount(200);
  await row(page, '195.txt').scrollIntoViewIfNeeded();
  await expect(rowNames(page)).toHaveCount(231);
  await button(page, 'Selecionar').click();
  await row(page, '150.txt').click();
  await button(page, 'Mandar para a Lixeira').click();
  await button(page, 'Mandar').click();
  await expect(row(page, '150.txt')).toHaveCount(0);
  await expect(rowNames(page)).toHaveCount(230);
  await expect(row(page, '151.txt')).toBeInViewport();
});

test('creates a folder, and tells a name that is there or that Windows refuses', async ({
  page,
}) => {
  await open(page, 'Documentos');
  await button(page, 'Ações da pasta').click();
  await button(page, 'Nova Pasta').click();
  const sheet = page.getByRole('dialog', { name: 'Nova Pasta' });
  const name = sheet.getByLabel('Nome');
  await expect(name).toBeFocused();
  await expect(sheet.getByRole('button', { name: 'Criar' })).toBeDisabled();
  await name.fill('Fotos');
  await name.press('Enter');
  await expect(sheet.getByRole('alert')).toHaveText('Já existe Fotos aqui.');
  await name.fill('a:b');
  await sheet.getByRole('button', { name: 'Criar' }).click();
  await expect(sheet.getByRole('alert')).toHaveText('Este nome não serve no Windows.');
  await name.fill('Viagem');
  await sheet.getByRole('button', { name: 'Criar' }).click();
  await expect(sheet).toBeHidden();
  await expect(row(page, 'Viagem')).toBeVisible();
  expect(folders.changes.map(({ newName }) => newName)).toEqual(['Fotos', 'Viagem']);
});

test('renames a file from its own actions, and keeps the focus on it', async ({ page }) => {
  await open(page, 'Documentos');
  await row(page, 'lista.txt').focus();
  await page.keyboard.press('Enter');
  await page
    .getByRole('dialog', { name: 'lista.txt' })
    .getByRole('button', { name: 'Renomear' })
    .click();
  const sheet = page.getByRole('dialog', { name: 'Renomear' });
  await expect(sheet.getByLabel('Nome')).toBeFocused();
  const chosen = () =>
    sheet
      .getByLabel('Nome')
      .evaluate((field: HTMLInputElement) =>
        field.value.slice(field.selectionStart!, field.selectionEnd!),
      );
  await expect.poll(chosen).toBe('lista');
  // Typing changes the name and leaves the extension.
  await page.keyboard.type('compras');
  await page.keyboard.press('Enter');
  await expect(sheet).toBeHidden();
  await expect(row(page, 'compras.txt')).toBeFocused();
  expect(folders.names('docs')).toEqual(['Fotos', 'Notas', 'conta.pdf', 'compras.txt']);
});

test('copies, and then moves, to another folder', async ({ page }) => {
  await open(page, 'Documentos');
  await select(page, 'conta.pdf', 'lista.txt');
  await expect(bar(page).getByText('2 itens selecionados').last()).toBeVisible();
  await button(page, 'Copiar').click();
  await enter(page, 'Notas');
  await button(page, 'Colar Aqui').click();
  await expect(rowNames(page)).toHaveText(['conta.pdf', 'lista.txt']);
  await expect(button(page, 'Colar Aqui')).toHaveCount(0);

  await page.locator('nav').getByRole('button', { name: 'Documentos' }).click();
  await select(page, 'Fotos');
  await button(page, 'Mover').click();
  await expect(button(page, 'Colar Aqui')).toBeDisabled();
  await enter(page, 'Notas');
  await button(page, 'Colar Aqui').click();
  const question = page.getByRole('dialog', { name: 'Mover Fotos para Notas?' });
  await question.getByRole('button', { name: 'Mover' }).click();
  await expect(rowNames(page)).toHaveText(['conta.pdf', 'lista.txt', 'Fotos']);
  await page.goBack();
  await expect(rowNames(page)).toHaveText(['Notas', 'conta.pdf', 'lista.txt']);
});

test('sends to the Recycle Bin only after the yes', async ({ page }) => {
  await open(page, 'Documentos');
  await select(page, 'conta.pdf', 'lista.txt');
  await button(page, 'Mandar para a Lixeira').click();
  const question = page.getByRole('dialog', { name: 'Mandar 2 itens para a Lixeira do PC?' });
  await question.getByRole('button', { name: 'Cancelar' }).click();
  expect(folders.changes).toEqual([]);
  await button(page, 'Mandar para a Lixeira').click();
  await question.getByRole('button', { name: 'Mandar' }).click();
  await expect(rowNames(page)).toHaveText(['Fotos', 'Notas']);
  expect(folders.changes).toHaveLength(1);
});

test('a name that is already there: replaces, or keeps both', async ({ page }) => {
  folders.items.set('docs/Notas', [file('lista.txt', 999)]);
  // A slow PC: a listing still unanswered when the test ends would fail it from inside the fake.
  let unanswered = 0;
  const answered = pc.files!;
  pc.files = async (request) => {
    if (request.path !== '/files/list') return answered(request);
    unanswered++;
    await new Promise((done) => setTimeout(done, 500));
    const answer = await answered(request);
    unanswered--;
    return answer;
  };
  await open(page, 'Documentos');
  for (const [answer, expected] of [
    ['Manter os Dois', ['lista.txt', 'lista (2).txt']],
    ['Substituir', ['lista.txt', 'lista (2).txt']],
  ] as const) {
    await row(page, 'lista.txt').click();
    await button(page, 'Copiar').click();
    await enter(page, 'Notas');
    await button(page, 'Colar Aqui').click();
    const question = page.getByRole('dialog', { name: 'Já existe lista.txt aqui.' });
    await question.getByRole('button', { name: answer }).click();
    await expect(question).toBeHidden();
    await expect(rowNames(page)).toHaveText([...expected]);
    // The rows of the folder left behind stay on screen and it may still be listing: only the answer for the folder
    // returned to says the screen is done.
    const listed = page.waitForResponse(
      (response) =>
        response.url().endsWith('/files/list') &&
        response.request().postDataJSON().folder.path.length === 0,
    );
    await page.goBack();
    await listed;
  }
  expect(folders.changes.map(({ conflict }) => conflict)).toEqual([
    'refuse',
    'rename',
    'refuse',
    'replace',
  ]);
  expect(folders.items.get('docs/Notas')![0].size).toBe(12);
  expect(unanswered).toBe(0);
});

test('a place the PC does not open is one line, and the way back stays', async ({ page }) => {
  await open(page, 'Documentos');
  const denied = { status: 409, kind: 'pc-files-refused', extra: { reason: 'denied' } };
  folders.listFailures.push(denied);
  await enter(page, 'Fotos');
  await expect(page.getByRole('alert')).toHaveText('Este lugar não pode ser aberto pelo uniover.');
  await page.goBack();
  await select(page, 'lista.txt');
  folders.answers.push({ failure: denied });
  await button(page, 'Mandar para a Lixeira').click();
  await button(page, 'Mandar').click();
  await expect(bar(page).getByRole('alert')).toContainText(
    'Este lugar não pode ser aberto pelo uniover.',
  );
  await expect(row(page, 'lista.txt')).toBeVisible();
});

test('the PC that did not end in time is asked again with the same id, and runs it once', async ({
  page,
}) => {
  await open(page, 'Documentos');
  await select(page, 'lista.txt');
  await button(page, 'Copiar').click();
  await enter(page, 'Fotos');
  folders.answers.push({ failure: { status: 504, kind: 'agent-timeout' }, done: true });
  await button(page, 'Colar Aqui').click();
  await expect(rowNames(page)).toHaveText(['praia.jpg', 'lista.txt']);
  expect(folders.changes).toHaveLength(2);
  expect(folders.changes[1].changeId).toBe(folders.changes[0].changeId);
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('goes on by itself after the yes on the PC', async ({ page }) => {
  folders.listFailures.push({ status: 403, kind: 'pc-device-pending' });
  await open(page);
  await row(page, 'Documentos').click();
  await expect(page.getByText('Aceite no PC para continuar.')).toBeVisible();
  await expect(row(page, 'Fotos')).toBeVisible();
});

test('brings two files, one after the other', async ({ page }) => {
  await open(page, 'Documentos');
  await select(page, 'conta.pdf', 'lista.txt');
  const saved: string[] = [];
  page.on('download', (download) => saved.push(download.suggestedFilename()));
  await button(page, 'Trazer para o Celular').click();
  await expect.poll(() => saved).toEqual(['conta.pdf', 'lista.txt']);
  const gets = pc.requests.filter(({ path }) => path === '/files/get');
  expect(gets.map(({ body }) => body?.['folder'])).toEqual([
    { root: 'docs', path: [] },
    { root: 'docs', path: [] },
  ]);
});

test('sends to the folder on show, and the file appears in it', async ({ page }) => {
  await open(page, 'Documentos', 'Fotos');
  await button(page, 'Ações da pasta').click();
  const picker = page.waitForEvent('filechooser');
  await button(page, 'Enviar para Esta Pasta').click();
  await (
    await picker
  ).setFiles([{ name: 'novo.txt', mimeType: 'text/plain', buffer: Buffer.from('novo') }]);
  await expect(rowNames(page)).toHaveText(['praia.jpg', 'novo.txt']);
  await expect(bar(page).getByText('Enviado para Fotos.')).toBeVisible();
  const put = pc.requests.find(({ path }) => path === '/files/put');
  expect(put?.body?.['folder']).toEqual({ root: 'docs', path: ['Fotos'] });
});

const SMALL = [320, 375, 768];

test('a file chosen after the files were turned off is not sent, and the reason shows', async ({
  page,
}, info) => {
  pc.status = {
    ...pc.status,
    capabilities: [...pc.status.capabilities!, 'pc.files.access.v1'],
  };
  let on = true;
  const answer = pc.files!;
  pc.files = async (request) =>
    request.path === '/files/access' ? { state: on ? 'on' : 'off' } : answer(request);
  await open(page, 'Documentos', 'Fotos');
  await button(page, 'Ações da pasta').click();
  const picker = page.waitForEvent('filechooser');
  await button(page, 'Enviar para Esta Pasta').click();
  const chooser = await picker;
  // Turned off at the PC while the picker is open.
  on = false;
  pc.status = {
    ...pc.status,
    capabilities: pc.status.capabilities!.filter((name) => name !== 'pc.files.v1'),
  };
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  const reason = page.locator('app-pc-files-page > p.ui-notice');
  await expect(reason).toContainText('Os arquivos pelo celular estão desligados.');
  await chooser.setFiles([{ name: 'novo.txt', mimeType: 'text/plain', buffer: Buffer.from('a') }]);
  for (const width of SMALL) {
    await page.setViewportSize({ width, height: 740 });
    await expect(reason).toBeInViewport({ ratio: 1 });
    await expectNoHorizontalScroll(page);
    await screenshot(page, join(SHOTS, `files-closed-${info.project.name}-${width}.png`));
  }
  expect(pc.requests.filter(({ path }) => path === '/files/put')).toHaveLength(0);
});

for (const closes of [false, true]) {
  const target = closes ? 'the reason' : 'the trail';
  test(`with no access to tell, the focus goes to ${target}`, async ({ page }, info) => {
    pc.status = {
      ...pc.status,
      capabilities: [...pc.status.capabilities!, 'pc.files.access.v1'],
    };
    let end!: () => void;
    const finished = new Promise<void>((resolve) => (end = resolve));
    const answer = pc.files!;
    pc.files = async (request) => {
      if (request.path === '/files/access') return { state: 'on' };
      if (request.path !== '/files/access/off') return answer(request);
      await finished;
      return { state: 'off' };
    };
    // Opened at the narrowest size, where the way has the least room.
    await page.setViewportSize({ width: SMALL[0], height: 740 });
    await open(page, 'Documentos');
    const off = page.locator('app-pc-files-access [data-action="files-off"]');
    await off.click();
    await page.getByRole('dialog').getByRole('button', { name: 'Desligar', exact: true }).click();
    // While the request is on its way, the PC stops telling about the access.
    const gone = closes ? ['pc.files.access.v1', 'pc.files.v1'] : ['pc.files.access.v1'];
    pc.status = {
      ...pc.status,
      capabilities: pc.status.capabilities!.filter((name) => !gone.includes(name)),
    };
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await expect(off).toHaveCount(0);
    end();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    const focused = closes ? page.locator('app-pc-files-page > p.ui-notice') : here(page);
    await expect(focused).toBeFocused();
    for (const width of SMALL) {
      await page.setViewportSize({ width, height: 740 });
      // A change of size alone does not scroll the way to its end again.
      await expect(focused).toBeInViewport(closes ? { ratio: 1 } : undefined);
      await expectNoHorizontalScroll(page);
      const name = `files-focus-${closes ? 'closed' : 'open'}-${info.project.name}-${width}.png`;
      await screenshot(page, join(SHOTS, name));
    }
  });
}

test('a long press starts the selection', async ({ page }) => {
  await open(page, 'Documentos');
  const box = (await row(page, 'lista.txt').boundingBox())!;
  await page.mouse.move(box.x + 60, box.y + 20);
  await page.mouse.down();
  await expect(row(page, 'lista.txt')).toHaveAttribute('aria-pressed', 'true');
  await page.mouse.up();
  await expect(row(page, 'lista.txt')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('at 360 px the bar ends with the screen and no action takes three lines', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await open(page, 'Documentos');
  await select(page, 'lista.txt');
  const box = await bar(page).locator('.bar').boundingBox();
  expect(Math.round(box!.y + box!.height)).toBe(740);
  for (const label of await bar(page).locator('.actions span').all()) {
    expect((await label.boundingBox())!.height).toBeLessThan(20);
  }
});

test('at 360 px the row of the access stays above the bar', async ({ page }) => {
  pc.status = {
    ...pc.status,
    capabilities: [...pc.status.capabilities!, 'pc.files.access.v1'],
  };
  const answer = pc.files!;
  pc.files = async (request) =>
    request.path === '/files/access'
      ? { state: 'on', at: '2026-12-01T12:00:00Z' }
      : answer(request);
  await page.setViewportSize({ width: 360, height: 740 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await open(page, 'Documentos');
  const access = page.locator('app-pc-files-access .ui-group');
  await expect(access).toBeVisible();
  await select(page, 'lista.txt');
  const box = (await bar(page).locator('.bar').boundingBox())!;
  expect(Math.round(box.y + box.height)).toBe(740);
  const above = (await access.boundingBox())!;
  expect(above.y + above.height).toBeLessThanOrEqual(box.y);
});

test('the way that does not fit fades at the edge instead of being cut', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await open(page, 'Documentos');
  const way = page.locator('nav ol');
  await expect(way).toHaveClass(/more-before/);
  await way.evaluate((node) => node.scrollTo({ left: 0, behavior: 'instant' }));
  await expect(way).not.toHaveClass(/more-before/);
});

test('the rows take the place of a drawing of the same height', async ({ page }) => {
  await open(page);
  const list = pc.files!;
  let go!: () => void;
  const held = new Promise<void>((resolve) => (go = resolve));
  pc.files = async (request) => {
    if (request.path === '/files/list') await held;
    return list(request);
  };
  await row(page, 'Documentos').click();
  const bone = (await page.locator('app-loading-frame .bones').first().boundingBox())!;
  go();
  const real = (await row(page, 'Fotos').boundingBox())!;
  expect(Math.abs(real.height - bone.height)).toBeLessThanOrEqual(1);
});

test('the field of the name has one outline', async ({ page }) => {
  await open(page, 'Documentos');
  await button(page, 'Ações da pasta').click();
  await button(page, 'Nova Pasta').click();
  const field = page.getByRole('dialog').getByRole('textbox');
  await expect(field).toBeFocused();
  await expect(field).toHaveCSS('outline-color', 'rgba(0, 0, 0, 0)');
});

const SIZES = [
  { width: 390, height: 664 },
  { width: 360, height: 740 },
] as const;
for (const viewport of SIZES) {
  for (const colorScheme of ['light', 'dark'] as const) {
    const label = `${viewport.width}x${viewport.height} ${colorScheme}`;
    test(`fits, can be touched and read in each state (${label})`, async ({ page }, info) => {
      await page.setViewportSize(viewport);
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
      folders.items
        .get('docs')!
        .push(
          file('Um nome bem comprido de um relatório da casa que passa da linha (2).pdf', 3 * MB),
          { ...file('nuvem.docx', MB), onPc: false },
          ...Array.from({ length: 12 }, (_, index) => file(`anexo ${index + 1}.txt`, 900)),
        );
      async function look(state: string) {
        await settle(page);
        await expectNoHorizontalScroll(page);
        expect(await smallTargets(page)).toEqual([]);
        await expectNoA11yViolations(page);
        const name = `pc-gerenciador-${state}-${info.project.name}-${viewport.width}-${colorScheme}`;
        await screenshot(page, join(SHOTS, `${name}.png`));
      }
      await open(page);
      await look('raizes');
      await enter(page, 'Documentos');
      await expect(row(page, 'nuvem.docx')).toContainText('Não está neste PC');
      // The way shows its end, where the person is, also with the buttons beside it.
      const way = await page
        .locator('nav ol')
        .evaluate((node) => node.getBoundingClientRect().right);
      const end = await here(page).evaluate((node) => node.getBoundingClientRect().right);
      expect(end).toBeLessThanOrEqual(way + 1);
      await look('pasta');
      await row(page, 'lista.txt').click();
      await look('acoes');
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await select(page, 'lista.txt');
      await look('selecao');
      await button(page, 'Mandar para a Lixeira').click();
      await look('pergunta');
      folders.answers.push({
        failure: { status: 409, kind: 'pc-files-refused', extra: { reason: 'denied' } },
      });
      await button(page, 'Mandar').click();
      await expect(bar(page).getByRole('alert')).toBeVisible();
      await look('erro');
      await button(page, 'Entendi').click();
      await select(page, 'lista.txt');
      await button(page, 'Copiar').click();
      await enter(page, 'Notas');
      await look('colar');
    });
  }
}
