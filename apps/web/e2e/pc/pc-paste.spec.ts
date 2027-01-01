import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { mockIdentityApi } from '../auth/identity-mock';
import { expect, screenshot, test } from '../fixtures';
import { afterFrames, settle } from '../screens/screen-helpers';
import { installFakeEventSource, mockTvApi } from '../tv/tv-mock';
import { type PcMock, READY, mockPcApi } from './pc-mock';
import { injectRtcScreenFrame, injectRtcScreenMonitors, installFakeRtc, rtcLog } from './rtc-fake';

// The API is mocked by the Playwright routes, which do not see what goes through the service worker.
test.use({ serviceWorkers: 'block' });

const LONG =
  'Um texto de teste, com acento e emoji 😀, que passa de quarenta letras.\nsegunda linha';
const LONG_ON_WINDOWS = LONG.replace(/\n/g, '\r\n');
/** Terminals take these keys too, and not Ctrl+V. */
const PASTE = [{ key: 'INSERT', modifiers: ['SHIFT'] }];
const THERE = 'O texto já está no PC. Se não apareceu, é só colar lá.';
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

test('the clipboard sheet: one tap types a short text on the PC, and its clipboard is left alone', async ({
  page,
}) => {
  await copyOnPhone(page, 'curto');
  await open(page, FULL);
  await key(page, 'clipboard');
  const sheet = page.getByRole('dialog', { name: 'Área de Transferência' });
  await sheet.getByRole('button', { name: 'Colar no PC' }).click();
  await expect(sheet.getByText('Enviado ao PC.')).toBeVisible();
  expect(typed()).toBe('curto');
  expect(order()).toEqual([]);
});

test('the clipboard sheet: a text with lines goes by the clipboard, and the notice claims no paste', async ({
  page,
}) => {
  await copyOnPhone(page, LONG);
  await open(page, FULL);
  await key(page, 'clipboard');
  const sheet = page.getByRole('dialog', { name: 'Área de Transferência' });
  await sheet.getByRole('button', { name: 'Colar no PC' }).click();
  await expect(sheet.getByText(THERE)).toBeVisible();
  expect(pc.sent('/clipboard/write')).toEqual([{ text: LONG_ON_WINDOWS }]);
  expect(pc.sent('/key')).toEqual(PASTE);
  expect(order()).toEqual(['/clipboard/write', '/key']);
  expect(typed()).toBe('');
});

test('the clipboard sheet: the text of the box goes before the one copied on the phone', async ({
  page,
}) => {
  await copyOnPhone(page, 'do celular');
  await open(page, FULL);
  await key(page, 'clipboard');
  const sheet = page.getByRole('dialog', { name: 'Área de Transferência' });
  await expect(sheet.getByRole('button', { name: 'Enviar ao PC' })).toHaveCount(0);
  const box = sheet.getByRole('textbox').first();
  await box.fill('da caixa');
  await sheet.getByRole('button', { name: 'Colar no PC' }).click();
  await expect(box).toHaveValue('');
  expect(typed()).toBe('da caixa');
  expect(order()).toEqual([]);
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

for (const { name, text, keys, writes } of [
  { name: 'short', text: 'curto', keys: [], writes: [] },
  { name: 'long, with a line break', text: LONG, keys: PASTE, writes: [{ text: LONG_ON_WINDOWS }] },
]) {
  test(`typing: the paste button of the line sends a ${name} text`, async ({ page }) => {
    await copyOnPhone(page, text);
    await open(page, FULL);
    await key(page, 'keyboard');
    const field = page.getByLabel('Digitar no PC');
    await expect(field).toBeFocused();
    await page.locator('.echo-paste').click();
    await expect.poll(() => pc.sent('/key')).toEqual(keys);
    await expect.poll(typed).toBe(writes.length ? '' : text);
    expect(pc.sent('/clipboard/write')).toEqual(writes);
    await expect(page.getByText(THERE)).toHaveCount(writes.length);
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
    expect(pc.sent('/clipboard/write')).toEqual([{ text: LONG_ON_WINDOWS }]);
    expect(typed()).toBe('curto');
  });
}

test('the paste shortcut pastes what the PC already has', async ({ page }) => {
  await open(page, FULL);
  await key(page, 'shortcuts');
  await page.locator('[data-shortcut="paste"]').click();
  await expect.poll(() => pc.sent('/key')).toEqual([{ key: 'V', modifiers: ['CTRL'] }]);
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

/** The standard of the round icons over the area (pc-frame.css): the circle, and its distance to the two edges. */
const TARGET = 44;
const GAP = 8;
const SCREEN = [...FULL, 'pc.rtc.v1', 'pc.screen.v1', 'pc.abs.v1'];
const MONITORS = [1, 2, 3].map((id) => ({ id, primary: id === 1, width: 1920, height: 1080 }));

/** The keys that reached the PC: on the Screen they go by the direct channel when it is up, and by the API when it is not. */
async function keysSent(page: Page): Promise<unknown[]> {
  const direct = ((await rtcLog(page))?.input ?? []).filter(
    (message) => message['k'] === 'cmd' && String(message['t']).startsWith('pc.key.'),
  );
  return [...direct.map((message) => message['b']), ...pc.sent('/key')];
}

/** The write waits for `release`, so what leaves before its answer can be seen. */
async function holdWrite(page: Page, status?: number) {
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  const seen = { writes: 0 };
  await page.context().route('**/clipboard/write', async (route) => {
    seen.writes += 1;
    await held;
    if (status === undefined) return route.fallback();
    return route.fulfill({ status, contentType: 'application/problem+json', body: '{}' });
  });
  return { seen, release };
}

async function typeOnScreen(page: Page, full = false, monitors = MONITORS): Promise<void> {
  await installFakeRtc(page);
  pc.status = { ...READY, apps: [...READY.apps], system: 'windows', capabilities: SCREEN };
  await page.goto('/pc/tela');
  await expect(page.locator('app-pc-bottom-keys .toggle')).toBeVisible({ timeout: 15_000 });
  await injectRtcScreenMonitors(page, monitors);
  await injectRtcScreenFrame(page, 1280, 720, 1);
  await expect(page.locator('app-pc-screen-page canvas')).toBeVisible();
  if (full) {
    await page.getByRole('button', { name: 'Mais opções', exact: true }).click();
    await page.getByRole('button', { name: 'Tela Cheia', exact: true }).click();
    await expect(page.locator('app-pc-screen-page .shell')).toHaveClass(/full/);
  }
  const field = page.getByLabel('Digitar no PC').filter({ visible: true });
  await field.focus();
  await expect(field).toBeFocused();
  await settle(page);
  await afterFrames(page, 4);
}

for (const { name, width, height, full } of [
  { name: 'upright', width: 390, height: 844, full: false },
  { name: 'narrow', width: 320, height: 568, full: false },
  { name: 'sideways', width: 844, height: 390, full: false },
  { name: 'full screen', width: 390, height: 844, full: true },
]) {
  for (const colorScheme of ['light', 'dark'] as const) {
    test(`typing on the Screen: the paste button is there, whole, and clear of the text (${name}, ${colorScheme})`, async ({
      page,
    }, info) => {
      await page.setViewportSize({ width, height });
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
      await copyOnPhone(page, LONG);
      await typeOnScreen(page, full);
      const paste = page.locator('app-pc-screen-page .echo-paste');
      await expect(paste).toBeVisible();
      const before = (await paste.boundingBox())!;
      expect(before.width).toBeGreaterThanOrEqual(TARGET);
      expect(before.height).toBeGreaterThanOrEqual(TARGET);

      await page.keyboard.type(
        'Bom dia, segue o relatório de ontem com a planilha nova e as notas',
      );
      await expect(page.locator('.echo-line')).toHaveText(/notas$/);
      await afterFrames(page, 3);
      expect(await paste.boundingBox(), 'it does not move with the text').toEqual(before);
      const line = (await page.locator('app-pc-screen-page .echo').boundingBox())!;
      expect(before.x + before.width, 'at the right end of the line').toBeCloseTo(
        line.x + line.width,
        0,
      );
      const others = await page
        .locator('app-pc-screen-page :is(.echo-line, .corner button)')
        .evaluateAll((all) =>
          all.map((one) => {
            const { left, top, right, bottom } = one.getBoundingClientRect();
            return { left, top, right, bottom };
          }),
        );
      expect(others, 'the line, the arrow, the mouse key and the monitors').toHaveLength(
        full ? 5 : 6,
      );
      for (const other of others) {
        const apart =
          other.left >= before.x + before.width ||
          other.right <= before.x ||
          other.top >= before.y + before.height ||
          other.bottom <= before.y;
        expect(apart, JSON.stringify({ before, other })).toBe(true);
      }

      if (process.env['PC_SHOTS'])
        await screenshot(
          page,
          join(
            process.env['PC_SHOTS'],
            `paste-${info.project.name}-${name.replace(/ /g, '-')}-${colorScheme}.png`,
          ),
        );

      // A real touch point: whatever is on top of it takes the tap. The keys wait for the answer to the write.
      const { seen, release } = await holdWrite(page);
      await page.mouse.click(before.x + before.width / 2, before.y + before.height / 2);
      await expect.poll(() => seen.writes).toBe(1);
      await afterFrames(page, 3);
      expect(await keysSent(page)).toEqual([]);
      release();
      await expect.poll(() => keysSent(page)).toMatchObject(PASTE);
      expect(pc.sent('/clipboard/write')).toEqual([{ text: LONG_ON_WINDOWS }]);
      await expect(page.getByLabel('Digitar no PC').filter({ visible: true })).toBeFocused();
    });
  }
}

test('typing on the Screen: with one monitor the line ends clear of the corner key', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await copyOnPhone(page, 'curto');
  await typeOnScreen(page, true, MONITORS.slice(0, 1));
  await page.keyboard.type('Bom dia, segue o relatório de ontem com a planilha nova e as notas');
  await expect(page.locator('.echo-line')).toHaveText(/notas$/);
  await afterFrames(page, 3);
  const paste = (await page.locator('app-pc-screen-page .echo-paste').boundingBox())!;
  const key = (await page.locator('app-pc-screen-page .corner .mouse').boundingBox())!;
  expect(key.x - (paste.x + paste.width)).toBeGreaterThanOrEqual(GAP);
});

test('typing on the Screen: a message under the image is not covered by the paste button', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await copyOnPhone(page, '');
  // With the row left open the image does not make room for the arrow: the typing has to ask for its own.
  await page.addInitScript(() =>
    localStorage.setItem('uniover.pc.keys-open.v1', '{"mouse":true,"screen":true}'),
  );
  await typeOnScreen(page);
  await page.locator('app-pc-screen-page .echo-paste').click();
  const notice = page.getByText('Nada copiado no celular.');
  await expect(notice).toBeVisible();
  await settle(page);
  const text = (await notice.boundingBox())!;
  const paste = (await page.locator('app-pc-screen-page .echo-paste').boundingBox())!;
  expect(text.y + text.height).toBeLessThanOrEqual(paste.y);
  expect(order()).toEqual([]);
});

test('typing on the Screen: a refused write sends no paste keys and types nothing', async ({
  page,
}) => {
  await copyOnPhone(page, LONG);
  await typeOnScreen(page);
  const write = await holdWrite(page, 500);
  await page.locator('app-pc-screen-page .echo-paste').click();
  await expect.poll(() => write.seen.writes).toBe(1);
  write.release();
  await expect(page.getByRole('alert').first()).toBeVisible();
  expect(await keysSent(page)).toEqual([]);
  expect(typed()).toBe('');
});
