import { Page } from '@playwright/test';
import { mockIdentityApi } from '../auth/identity-mock';
import { expect, test } from '../fixtures';
import { mockPcApi } from '../pc/pc-mock';
import { settle } from '../screens/screen-helpers';
import {
  HOT_STATE,
  TvMock,
  emitSse,
  installFakeEventSource,
  mockTvApi,
  waitForTvStream,
} from '../tv/tv-mock';

// The routes of Playwright mock the API and do not see what goes through the service worker.
test.use({ serviceWorkers: 'block' });

/** The system font changes with the device: the one of the machine, and a wide one set through the CSSOM. */
const FONTS = ['', 'Verdana, "DejaVu Sans", sans-serif'];

let tv: TvMock;

test.beforeEach(async ({ context, page }) => {
  const identity = await mockIdentityApi(context);
  identity.loggedIn = true;
  await mockPcApi(context, identity);
  tv = await mockTvApi(context, identity);
  await installFakeEventSource(page);
});

async function openTv(page: Page, state = HOT_STATE): Promise<void> {
  tv.state = { ...state };
  await page.goto('/tv');
  await waitForTvStream(page, tv);
  await emitSse(page, 'tv.state', state);
}

async function fromTvMenu(page: Page, item: string): Promise<void> {
  await openTv(page);
  await page.getByRole('button', { name: 'Mais opções' }).click();
  await page.getByRole('dialog').getByRole('button', { name: item, exact: true }).click();
}

interface Look {
  readonly open: (page: Page) => Promise<void>;
  readonly background: '--a-surface' | '--a-surface-raised';
  /** Of the sheet on a wide screen: all of it, or a card of 34rem in the middle. */
  readonly wide: 1280 | 544;
  /** Of a button of the last row: its height, the space under it and the one to the next. */
  readonly tall: 44 | 48;
  readonly below: number;
  readonly gap: number;
  /** How long the way out lasts (ms). */
  readonly exit: number;
}

const SHEETS: Record<string, Look> = {
  'app-install-hint-sheet': {
    open: async (page) => {
      await page.goto('/ajustes/aparencia');
      await page.getByRole('button', { name: /^Adicionar à Tela de Início/ }).click();
    },
    background: '--a-surface-raised',
    wide: 544,
    tall: 44,
    below: 12,
    gap: 10,
    exit: 160,
  },
  'app-pc-confirm-sheet': {
    open: async (page) => {
      await page.goto('/pc/energia');
      await page.getByRole('button', { name: 'Desligar', exact: true }).click();
    },
    background: '--a-surface',
    wide: 1280,
    tall: 48,
    below: 20,
    gap: 12,
    exit: 200,
  },
  'app-tv-cleanup-sheet': {
    open: (page) => fromTvMenu(page, 'Limpar'),
    background: '--a-surface',
    wide: 1280,
    tall: 48,
    below: 20,
    gap: 10,
    exit: 200,
  },
  'app-tv-customize-sheet': {
    open: (page) => fromTvMenu(page, 'Personalizar'),
    background: '--a-surface-raised',
    wide: 544,
    tall: 44,
    below: 12,
    gap: 10,
    exit: 200,
  },
  'app-tv-pair-sheet': {
    open: async (page) => {
      await openTv(page, { ...HOT_STATE, connection: 'not_paired' });
      await page.locator('.tv-notice.shown').getByRole('button', { name: 'Parear' }).click();
    },
    background: '--a-surface',
    wide: 1280,
    tall: 48,
    below: 20,
    gap: 10,
    exit: 200,
  },
};

for (const [host, look] of Object.entries(SHEETS)) {
  test(`${host} keeps its box, its colours and its way out`, async ({ page }) => {
    await look.open(page);
    const sheet = page.locator(`${host} dialog`);
    await expect(sheet).toBeVisible();

    for (const font of FONTS) {
      await page.evaluate((family) => (document.body.style.fontFamily = family), font);
      for (const width of [390, 1280]) {
        for (const colorScheme of ['light', 'dark'] as const) {
          await page.setViewportSize({ width, height: 800 });
          await page.emulateMedia({ colorScheme });
          await settle(page);
          const seen = await sheet.evaluate((dialog, token) => {
            const probe = dialog.appendChild(document.createElement('i'));
            probe.style.setProperty('background', `var(${token})`);
            const background = getComputedStyle(probe).backgroundColor;
            probe.remove();
            const style = getComputedStyle(dialog);
            const box = dialog.getBoundingClientRect();
            return {
              colour: style.backgroundColor === background,
              corner: style.borderRadius,
              backdrop: getComputedStyle(dialog, '::backdrop').backgroundColor,
              box: { x: box.x, width: box.width, bottom: box.bottom },
              inner: parseFloat(style.paddingLeft),
              buttons: [...dialog.querySelectorAll<HTMLElement>('.footer button')].map((button) => {
                const { x, width, height, bottom } = button.getBoundingClientRect();
                const { paddingLeft, paddingRight } = getComputedStyle(button);
                const range = document.createRange();
                range.selectNodeContents(button);
                const label = range.getBoundingClientRect();
                const before = button.style.cssText;
                button.style.flex = 'none';
                button.style.width = 'max-content';
                const needed = button.getBoundingClientRect().width;
                button.style.cssText = before;
                return {
                  x,
                  width,
                  height,
                  bottom,
                  needed,
                  /** The room left on the tighter side between the label and the padding. */
                  spare: Math.min(
                    label.left - x - parseFloat(paddingLeft),
                    x + width - parseFloat(paddingRight) - label.right,
                  ),
                };
              }),
            };
          }, look.background);

          const at = `${host} at ${width}, ${colorScheme}, ${font || 'system font'}`;
          expect(seen, at).toMatchObject({
            colour: true,
            corner: '28px 28px 0px 0px',
            backdrop: 'rgba(8, 16, 10, 0.52)',
          });
          const near = (value: number, wanted: number, what: string) =>
            expect(
              Math.abs(value - wanted),
              `${at}: ${what} ${value}, not ${wanted}`,
            ).toBeLessThanOrEqual(1);
          const box = Math.min(width, look.wide);
          near(seen.box.width, box, 'width');
          near(seen.box.x, (width - box) / 2, 'left');
          near(seen.box.bottom, 800, 'bottom');
          const count = seen.buttons.length;
          const each = (box - 2 * seen.inner - look.gap * (count - 1)) / count;
          // Equal shares when every label fits in its own; if not, the longer one takes room from the other.
          const equal = seen.buttons.every((button) => button.needed <= each);
          let left = seen.box.x + seen.inner;
          seen.buttons.forEach((button) => {
            if (equal) near(button.width, each, 'button width');
            near(button.x, left, 'button left');
            left = button.x + button.width + look.gap;
            expect(button.spare, `${at}: room around the label`).toBeGreaterThanOrEqual(-0.5);
            near(button.height, look.tall, 'button height');
            near(button.bottom, 800 - look.below, 'button bottom');
          });
          near(left - look.gap, seen.box.x + box - seen.inner, 'end of the row');
        }
      }
    }

    const exit = await sheet.evaluate((dialog) => {
      dialog.dispatchEvent(new Event('cancel', { cancelable: true }));
      const fade = dialog
        .getAnimations()
        .find((running) => (running as CSSTransition).transitionProperty === 'opacity');
      const shown = getComputedStyle(dialog).display !== 'none';
      return fade?.effect?.getTiming().duration ?? (shown ? 'closed, and still shown' : 0);
    });
    expect(exit, `${host}: the way out`).toBe(look.exit);
    await expect(sheet).toHaveCount(0);
  });
}

for (const [name, open, restore] of [
  [
    'the TV',
    (page: Page) => fromTvMenu(page, 'Personalizar'),
    /^(Restaurar Padrão|Voltar ao Padrão da TV)$/,
  ],
  [
    'the home',
    async (page: Page) => {
      await page.goto('/');
      await page.getByRole('button', { name: 'Ordenar' }).click();
    },
    'Voltar ao Padrão',
  ],
] as const) {
  test(`Personalizar of ${name} keeps its buttons in one line at 360 px`, async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 740 });
    await open(page);
    const button = page.getByRole('dialog').getByRole('button', { name: restore });
    await expect(button).toBeVisible();
    // The longest of the texts the frame gets, so the rule holds for all of them.
    const look = await button.evaluate((element) => {
      const lines = () => {
        const range = document.createRange();
        range.selectNodeContents(element);
        return new Set([...range.getClientRects()].map(({ top }) => Math.round(top))).size;
      };
      const seen = [lines()];
      element.textContent = 'Voltar ao Padrão da TV';
      const bar = element.parentElement!;
      return { lines: [...seen, lines()], over: bar.scrollWidth - bar.clientWidth };
    });
    expect(look).toEqual({ lines: [1, 1], over: 0 });
  });
}

test('a focused field shows one outline', async ({ page }) => {
  await page.goto('/compras/lista');
  const field = page.getByRole('textbox', { name: 'Adicionar à lista' });
  await field.focus();
  await expect(field).toHaveCSS('outline-color', 'rgba(0, 0, 0, 0)');
  await expect(field).not.toHaveCSS('box-shadow', 'none');
});
