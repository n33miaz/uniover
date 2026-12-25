import type { Page } from '@playwright/test';
import { mockIdentityApi } from '../auth/identity-mock';
import { expect, test } from '../fixtures';
import { settle } from '../screens/screen-helpers';
import { installFakeEventSource, mockTvApi } from '../tv/tv-mock';
import { type PcMock, READY, mockPcApi } from './pc-mock';

// The API is mocked by the Playwright routes, which do not see what goes through the service worker.
test.use({ serviceWorkers: 'block' });

const LONG =
  'Um texto de teste, com acento e emoji 😀, que passa de quarenta letras.\nsegunda linha';
const PASTE = [{ key: 'V', modifiers: ['CTRL'] }];
let pc: PcMock;

/** What is copied on the phone; `null` refuses the read, as a phone does outside of a tap. */
const copyOnPhone = (page: Page, text: string | null) =>
  page.addInitScript((copied) => {
    const readText = () =>
      copied === null
        ? Promise.reject(new DOMException('refused', 'NotAllowedError'))
        : Promise.resolve(copied);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { readText } });
  }, text);

async function open(page: Page, capabilities: string[]): Promise<void> {
  pc.status = { ...READY, apps: [...READY.apps], system: 'windows', capabilities };
  await page.goto('/pc');
  await expect(page.locator('app-pc-bottom-keys .key').first()).toBeEnabled({ timeout: 15_000 });
  await settle(page);
}
const FULL = ['pc.key.v2', 'pc.text.v2', 'pc.text.v3', 'pc.clipboard.v1'];
const key = (page: Page, name: string) =>
  page.locator(`app-pc-bottom-keys [data-key="${name}"]`).click();
/** The writes and the keys, in the order they reached the API. */
const order = () =>
  pc.requests.map((r) => r.path).filter((path) => path === '/clipboard/write' || path === '/key');
const typed = () =>
  pc
    .sent('/text')
    .map((body) => body['text'] ?? '')
    .join('');

test.beforeEach(async ({ context, page }) => {
  const identity = await mockIdentityApi(context);
  identity.loggedIn = true;
  pc = await mockPcApi(context, identity);
  await mockTvApi(context, identity);
  await installFakeEventSource(page);
});

test('the clipboard sheet: one tap writes the text on the PC and pastes it', async ({ page }) => {
  await copyOnPhone(page, 'curto');
  await open(page, FULL);
  await key(page, 'clipboard');
  const sheet = page.getByRole('dialog', { name: 'Área de Transferência' });
  await sheet.getByRole('button', { name: 'Colar no PC' }).click();
  await expect(sheet.getByText('Colado no PC.')).toBeVisible();
  expect(pc.sent('/clipboard/write')).toEqual([{ text: 'curto' }]);
  expect(pc.sent('/key')).toEqual(PASTE);
  expect(order()).toEqual(['/clipboard/write', '/key']);
});

test('the clipboard sheet: "Enviar ao PC" only leaves the text there', async ({ page }) => {
  await copyOnPhone(page, '');
  await open(page, FULL);
  await key(page, 'clipboard');
  const sheet = page.getByRole('dialog', { name: 'Área de Transferência' });
  await sheet.getByRole('textbox').first().fill('guardado');
  await sheet.getByRole('button', { name: 'Enviar ao PC' }).click();
  await expect(sheet.getByText('Enviado.')).toBeVisible();
  expect(pc.sent('/clipboard/write')).toEqual([{ text: 'guardado' }]);
  expect(pc.sent('/key')).toEqual([]);
});

test('the clipboard sheet: a refused read says what to do, and nothing leaves', async ({
  page,
}) => {
  await copyOnPhone(page, null);
  await open(page, FULL);
  await key(page, 'clipboard');
  const sheet = page.getByRole('dialog', { name: 'Área de Transferência' });
  await sheet.getByRole('button', { name: 'Colar no PC' }).click();
  await expect(sheet.getByRole('alert')).toContainText('Cole à mão na caixa acima');
  expect(order()).toEqual([]);
});

for (const [name, text, sent] of [
  ['short', 'curto', 'curto'],
  ['long, with a line break', LONG, LONG.replace('\n', '\r\n')],
]) {
  test(`typing: the paste button of the line pastes a ${name} text`, async ({ page }) => {
    await copyOnPhone(page, text);
    await open(page, FULL);
    await key(page, 'keyboard');
    const field = page.getByLabel('Digitar no PC');
    await expect(field).toBeFocused();
    await page.locator('.echo-paste').click();
    await expect.poll(() => pc.sent('/key')).toEqual(PASTE);
    expect(pc.sent('/clipboard/write')).toEqual([{ text: sent }]);
    expect(typed()).toBe('');
    await expect(field).toBeFocused();
  });
}

/** A real paste in the field, by the browser itself: the menu of the phone and a physical Ctrl+V arrive like this. */
async function pasteInField(page: Page, text: string): Promise<void> {
  await page.evaluate((value) => {
    const data = new DataTransfer();
    data.setData('text/plain', value);
    const field = document.activeElement as HTMLTextAreaElement;
    if (
      !field.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, cancelable: true }))
    )
      return;
    // The event of a script pastes nothing: the browser's own insertion follows, with the input type of a paste.
    field.setRangeText(value, field.selectionStart, field.selectionEnd, 'end');
    field.dispatchEvent(new InputEvent('input', { inputType: 'insertFromPaste', bubbles: true }));
  }, text);
}

for (const [how, put] of [
  ['the menu of the phone', pasteInField],
  ['the suggestion of the keyboard', (page: Page, text: string) => page.keyboard.insertText(text)],
] as const) {
  test(`typing: a text put in the field by ${how} reaches the PC, short or long`, async ({
    page,
  }) => {
    await open(page, FULL);
    await key(page, 'keyboard');
    await expect(page.getByLabel('Digitar no PC')).toBeFocused();
    await put(page, 'curto');
    await expect.poll(typed).toBe('curto');
    expect(order()).toEqual([]);
    await put(page, LONG);
    await expect.poll(() => pc.sent('/key')).toEqual(PASTE);
    expect(pc.sent('/clipboard/write')).toEqual([{ text: LONG.replace('\n', '\r\n') }]);
    expect(typed()).toBe('curto');
  });
}

test('the paste shortcut pastes what the PC already has', async ({ page }) => {
  await open(page, FULL);
  await key(page, 'shortcuts');
  await page.locator('[data-shortcut="paste"]').click();
  await expect.poll(() => pc.sent('/key')).toEqual(PASTE);
  expect(pc.sent('/clipboard/write')).toEqual([]);
});

test('a PC without the clipboard says so, and the paste button of the line types instead', async ({
  page,
}) => {
  await copyOnPhone(page, 'curto');
  await open(page, ['pc.key.v2', 'pc.text.v2']);
  await expect(page.locator('app-pc-bottom-keys [data-key="clipboard"]')).toHaveCount(0);
  await key(page, 'keyboard');
  await page.locator('.echo-paste').click();
  await expect.poll(typed).toBe('curto');
  expect(order()).toEqual([]);

  await page.goto('/pc/area-de-transferencia');
  await expect(page.getByText('Este PC ainda não troca a área de transferência')).toBeVisible();
});
