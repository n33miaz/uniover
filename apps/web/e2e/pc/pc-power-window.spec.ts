import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Locator, Page } from '@playwright/test';
import { mockIdentityApi } from '../auth/identity-mock';
import { expect, expectNoHorizontalScroll, screenshot, test } from '../fixtures';
import { expectNoA11yViolations, settle, smallTargets } from '../screens/screen-helpers';
import {
  HOT_STATE,
  type TvMock,
  emitSse,
  installFakeEventSource,
  mockTvApi,
  waitForTvStream,
} from '../tv/tv-mock';
import { type PcMock, READY, mockPcApi } from './pc-mock';

// The API is mocked by the Playwright routes, which do not see what goes through the service worker.
test.use({ serviceWorkers: 'block' });

const SHOTS = process.env['PC_SHOTS'] ?? 'test-results';

let pc: PcMock;
let tv: TvMock;

test.beforeEach(async ({ context, page }) => {
  const identity = await mockIdentityApi(context);
  identity.loggedIn = true;
  pc = await mockPcApi(context, identity);
  pc.status = {
    ...READY,
    capabilities: [
      'pc.power.v2',
      'pc.power.cancel.v1',
      'pc.power.schedule.v1',
      'pc.power.hibernate.v1',
      'pc.power.lid.v1',
    ],
  };
  tv = await mockTvApi(context, identity);
  tv.tvs = [
    {
      id: '11111111-1111-4111-8111-111111111111',
      name: 'TV',
      isDefault: true,
      agentSlug: 'pc-test',
      kind: 'android',
      online: true,
      capabilities: ['tv.remote', 'tv.kind.android', 'tv.power.off.v1'],
    },
  ];
  await installFakeEventSource(page);
});

async function openTvWindow(page: Page): Promise<Locator> {
  tv.state = { ...HOT_STATE };
  await page.goto('/tv');
  await waitForTvStream(page, tv);
  await emitSse(page, 'tv.state', HOT_STATE);
  await page.locator('button.circle.power').click();
  return page.getByRole('dialog', { name: 'Desligar a TV' });
}

async function openPcWindow(page: Page): Promise<Locator> {
  await page.goto('/pc');
  await page.locator('button.circle.power:enabled').click();
  return page.getByRole('dialog', { name: 'Energia do PC' });
}

/** What makes two windows the same one: the box, and every row with its icon, its name and its place inside it. */
const lookOf = (sheet: Locator, rows: readonly string[]) =>
  sheet.evaluate((dialog, names) => {
    const style = (element: Element, keys: readonly string[]) => {
      const computed = getComputedStyle(element);
      return keys.map((key) => computed.getPropertyValue(key));
    };
    const from = dialog.getBoundingClientRect();
    const place = (element: Element) => {
      const { left, width, height } = element.getBoundingClientRect();
      return [left - from.left, width, height].map(Math.round);
    };
    const box = [
      'background-color',
      'border-radius',
      'border-color',
      'box-shadow',
      'padding',
      'gap',
    ];
    const heads = [...dialog.querySelectorAll('.opt-head')];
    return {
      window: [Math.round(from.left), Math.round(from.width), ...style(dialog, box)],
      backdrop: getComputedStyle(dialog, '::backdrop').backgroundColor,
      motion: style(dialog, ['transition-property', 'transition-duration']),
      heading: dialog.querySelectorAll(':scope > :is(h1, h2, h3)').length,
      rows: names.map((name) => {
        const head = heads.find((h) => h.querySelector('.opt-title')?.textContent?.trim() === name);
        if (!head) return `${name}: missing`;
        const icon = head.querySelector('.opt-icon')!;
        return [
          ...place(head),
          ...style(head.closest('.opt')!, box),
          ...style(head, ['font-size', 'font-weight', 'color']),
          ...place(icon),
          ...style(icon, ['background-color', 'color', 'border-radius']),
        ];
      }),
    };
  }, rows);

for (const colorScheme of ['light', 'dark'] as const) {
  test(`the PC opens the window of the TV, closed and with the schedule open (${colorScheme})`, async ({
    page,
  }, info) => {
    await page.setViewportSize({ width: 412, height: 915 });
    await page.emulateMedia({ colorScheme });
    const pictures: string[] = [];
    const seen: Record<string, unknown[]> = {};
    for (const [name, open] of [
      ['tv', openTvWindow],
      ['pc', openPcWindow],
    ] as const) {
      const sheet = await open(page);
      await expect(sheet).toBeVisible();
      const take = async () => {
        await page.mouse.move(0, 0);
        await settle(page);
        (seen[name] ??= []).push(await lookOf(sheet, ['Desligar', 'Agendar Desligamento']));
        const shot = info.outputPath(`${name}-${pictures.length}.png`);
        await screenshot(page, shot);
        pictures.push(readFileSync(shot).toString('base64'));
      };
      await take();
      await sheet.getByRole('button', { name: 'Agendar Desligamento' }).click();
      await sheet.getByRole('button', { name: '1 h', exact: true }).click();
      await take();
    }
    // One picture: TV and PC side by side, closed and then open.
    await page.setViewportSize({ width: 1689, height: 935 });
    await page.goto('about:blank');
    await page.setContent(
      `<body style="margin:10px;display:flex;gap:7px;background:#888">${[0, 2, 1, 3]
        .map((at) => `<img width="412" src="data:image/png;base64,${pictures[at]}">`)
        .join('')}</body>`,
    );
    const path = join(SHOTS, `power-window-tv-pc-${info.project.name}-${colorScheme}.png`);
    await screenshot(page, path);
    await info.attach(`tv-pc-${colorScheme}`, { path, contentType: 'image/png' });
    expect(seen['pc']).toEqual(seen['tv']);
  });
}

/** The system font changes with the device: a wide one set through the CSSOM, and then the one of the machine. */
const FONTS = ['Verdana, "DejaVu Sans", sans-serif', ''];

/** The title of a row that opens: the width its text needs in one line, the width it has, and where the text falls. */
const titleOf = (title: Locator) =>
  title.evaluate((element: HTMLElement) => {
    const head = element.closest('.opt-head')!;
    const { paddingRight, columnGap } = getComputedStyle(head);
    const row = head.getBoundingClientRect();
    const icon = head.querySelector('.opt-icon')!.getBoundingClientRect();
    const arrow = head.querySelector('.chevron')!.getBoundingClientRect();
    const range = document.createRange();
    range.selectNodeContents(element);
    const text = range.getBoundingClientRect();
    const box = element.getBoundingClientRect();
    const lines = new Set([...range.getClientRects()].map(({ top }) => Math.round(top))).size;
    const overflow = head.scrollWidth - head.clientWidth;
    const before = element.style.cssText;
    element.style.flex = 'none';
    element.style.width = 'max-content';
    element.style.maxWidth = 'none';
    element.style.whiteSpace = 'nowrap';
    const needed = element.getBoundingClientRect().width;
    element.style.cssText = before;
    return {
      needed,
      room: box.width,
      /** What the row can give: from the icon to its right padding, without the arrow and the two gaps. */
      free:
        row.right - parseFloat(paddingRight) - arrow.width - icon.right - 2 * parseFloat(columnGap),
      lines,
      overflow,
      /** The space left on the tighter side: between the text and its box, and above and below it in the row. */
      spare: Math.min(
        text.left - box.left,
        box.right - text.right,
        text.top - row.top,
        row.bottom - text.bottom,
      ),
    };
  });

for (const [width, height] of [
  [360, 740],
  [412, 915],
  [1280, 800],
] as const) {
  for (const colorScheme of ['light', 'dark'] as const) {
    test(`Mais opções opens in its place and everything fits at ${width}x${height} (${colorScheme})`, async ({
      page,
    }, info) => {
      await page.setViewportSize({ width, height });
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
      const sheet = await openPcWindow(page);
      const more = sheet.getByRole('button', { name: 'Mais opções' });
      const top = (await more.boundingBox())!.height;
      const title = sheet.locator('.opt-title', { hasText: 'Agendar Desligamento' });
      for (const font of FONTS) {
        await page.evaluate((family) => (document.body.style.fontFamily = family), font);
        await settle(page);
        const seen = await titleOf(title);
        const what = `${font || 'system font'}: ${JSON.stringify(seen)}`;
        expect(seen.room, `the title has all the room of the row, ${what}`).toBeCloseTo(
          seen.free,
          0,
        );
        expect(seen.lines, `one line when it fits, two at most, ${what}`).toBe(
          seen.needed <= seen.room ? 1 : 2,
        );
        expect(seen.spare, `no letter cut or over its neighbours, ${what}`).toBeGreaterThan(-0.5);
        expect(seen.overflow, `nothing leaves the row, ${what}`).toBeLessThanOrEqual(0);
      }
      await more.click();
      await settle(page);
      expect((await more.boundingBox())!.height).toBe(top);
      await expect(sheet.locator('.opt-title')).toHaveText([
        'Desligar',
        'Agendar Desligamento',
        'Suspender',
        'Mais opções',
        'Reiniciar',
        'Bloquear',
        'Desligar o Monitor',
        'Hibernar',
        'Encerrar Sessão',
      ]);
      // A tall content scrolls inside the window, which stays whole on the screen.
      const box = (await sheet.boundingBox())!;
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.y + box.height).toBeLessThanOrEqual(height);
      await expectNoHorizontalScroll(page);
      expect(await smallTargets(page)).toEqual([]);
      await expectNoA11yViolations(page);
      const wider = await sheet
        .locator('app-pc-lid-line :is(.options, label)')
        .evaluateAll((all) => all.filter((o) => o.scrollWidth > o.clientWidth).length);
      expect(wider, 'the choices of the lid fit in their card').toBe(0);
      const fold = (await sheet.locator('#power-more-body .opt-inner').boundingBox())!;
      for (const options of await sheet.locator('app-pc-lid-line .options').all()) {
        const { x, width: wide } = (await options.boundingBox())!;
        expect(x + wide).toBeLessThanOrEqual(fold.x + fold.width - 12);
      }
      const shot = (name: string) =>
        join(SHOTS, `pc-power-${name}-${info.project.name}-${width}x${height}-${colorScheme}.png`);
      await screenshot(page, shot('more'));
      await sheet.getByRole('radio').last().scrollIntoViewIfNeeded();
      await screenshot(page, shot('lid'));

      await sheet.evaluate((dialog) => dialog.scrollTo(0, 0));
      await sheet.getByRole('button', { name: 'Desligar', exact: true }).click();
      await expect(sheet.getByRole('button', { name: /^Cancelar desligamento/ })).toBeVisible();
      await expectNoA11yViolations(page);
      await screenshot(page, shot('counting'));
    });
  }
}

for (const size of [130, 200]) {
  for (const colorScheme of ['light', 'dark'] as const) {
    test(`the choices of the lid stay in their card with text at ${size}% (${colorScheme})`, async ({
      page,
    }, info) => {
      await page.setViewportSize({ width: 360, height: 740 });
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
      const sheet = await openPcWindow(page);
      await page.evaluate((to) => (document.documentElement.style.fontSize = `${to}%`), size);
      await sheet.getByRole('button', { name: 'Mais opções' }).click();
      await settle(page);
      const fold = (await sheet.locator('#power-more-body .opt-inner').boundingBox())!;
      const groups = await sheet.locator('app-pc-lid-line .options').all();
      expect(groups).toHaveLength(2);
      for (const options of groups) {
        const box = (await options.boundingBox())!;
        expect(box.x + box.width).toBeLessThanOrEqual(fold.x + fold.width - 12);
        const labels = await options.locator('label').all();
        expect(labels).toHaveLength(3);
        for (const label of labels) {
          const place = (await label.boundingBox())!;
          const text = (await label.locator('span').boundingBox())!;
          expect(place.height).toBeGreaterThanOrEqual(44);
          expect(place.x + place.width).toBeLessThanOrEqual(box.x + box.width);
          expect(text.x).toBeGreaterThanOrEqual(place.x);
          expect(text.x + text.width).toBeLessThanOrEqual(place.x + place.width);
          expect(text.y).toBeGreaterThanOrEqual(place.y);
          expect(text.y + text.height).toBeLessThanOrEqual(place.y + place.height);
        }
      }
      expect(await smallTargets(page)).toEqual([]);
      await sheet.getByRole('radio').last().scrollIntoViewIfNeeded();
      await screenshot(
        page,
        join(SHOTS, `pc-power-lid-${info.project.name}-360x740-text${size}-${colorScheme}.png`),
      );
    });
  }
}

test('the keys of the mouse are open each time the app starts, and the skeleton already has them', async ({
  page,
}) => {
  await page.addInitScript(() =>
    localStorage.setItem('uniover.pc.keys-open.v1', '{"mouse":false,"screen":false}'),
  );
  await page.goto('/pc');
  const toggle = page.locator('app-pc-bottom-keys .toggle');
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  // Another page of the app and back: still the same run of the app.
  await page.getByRole('link', { name: 'Voltar ao Início' }).click();
  await expect(page.locator('app-pc-page')).toHaveCount(0);
  await page.goBack();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');

  let answer!: () => void;
  const held = new Promise<void>((resolve) => (answer = resolve));
  await page.route('**/api/v1/pc/status**', async (route) => {
    await held;
    await route.fallback();
  });
  await page.reload();
  await expect(page.locator('app-pc-loading .key')).toHaveCount(5);
  answer();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
});
