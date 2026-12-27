import AxeBuilder from '@axe-core/playwright';
import { Locator, Page } from '@playwright/test';
import { IdentityMock, mockIdentityApi } from '../auth/identity-mock';
import { expect, expectNoHorizontalScroll, screenshot, test } from '../fixtures';
import { expectNoA11yViolations, settle } from '../screens/screen-helpers';
import {
  HOT_STATE,
  MockTvState,
  TvMock,
  emitSse,
  installFakeEventSource,
  mockTvApi,
  waitForTvStream,
} from './tv-mock';

// A API é simulada pelas rotas do Playwright, que não enxergam o que passa pelo service worker.
test.use({ serviceWorkers: 'block' });

let tv: TvMock;
let identity: IdentityMock;

test.beforeEach(async ({ context, page }) => {
  identity = await mockIdentityApi(context);
  identity.loggedIn = true;
  tv = await mockTvApi(context, identity);
  await installFakeEventSource(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
});

async function openTv(page: Page) {
  await page.goto('/tv');
  await waitForTvStream(page, tv);
  await emitSse(page, 'tv.state', HOT_STATE);
  await emitSse(page, 'tv.shortcuts', tv.shortcuts);
  await expect(page.locator('.shortcuts .shortcut').first()).toBeVisible();
}

const send = async (page: Page, state: Partial<MockTvState> & { wakeHints?: string[] }) => {
  tv.state = { ...HOT_STATE, ...state };
  await emitSse(page, 'tv.state', tv.state);
};
const line = (page: Page) => page.locator('.tv-notice.shown');

/**
 * Quanto do texto fica de fora, em px: o que a caixa cresce sem o limite de linhas, ou o que passa da largura dela. O
 * `scrollHeight` não serve: há WebKit em que ele não conta as linhas que o limite esconde.
 */
const cutOf = (label: Locator) =>
  label.evaluate((el: HTMLElement) => {
    const shown = el.getBoundingClientRect().height;
    const before = el.style.webkitLineClamp;
    el.style.webkitLineClamp = 'none';
    const taller = el.getBoundingClientRect().height - shown;
    const wider = el.scrollWidth - el.clientWidth;
    el.style.webkitLineClamp = before;
    return Math.max(taller, wider);
  });

/** O aviso, o que o botão dele diz e como ele aparece. */
const CASES: readonly {
  readonly label: string;
  readonly button: string | null;
  readonly raise: (page: Page) => Promise<void>;
}[] = [
  {
    label: 'Falha ao Conectar',
    button: 'Tentar',
    raise: (page) => send(page, { agentOnline: false, connection: 'disconnected', volume: null }),
  },
  { label: 'Ligando', button: null, raise: (page) => send(page, { connection: 'waking' }) },
  {
    label: 'Pareie a TV',
    button: 'Parear',
    raise: (page) => send(page, { connection: 'not_paired' }),
  },
  {
    label: 'Use o Controle da TV',
    button: 'Ver',
    raise: (page) => send(page, { wakeHints: ['replug'] }),
  },
  {
    label: 'Ajuste a TV',
    button: 'Ver',
    raise: (page) => send(page, { wakeHints: ['screenless_off'] }),
  },
  {
    label: 'Marque Sempre permitir',
    button: null,
    raise: (page) => send(page, { adbPermission: 'pending' }),
  },
  {
    label: 'Aceite na TV',
    button: 'Pedir',
    raise: (page) => send(page, { adbPermission: 'missing', adbPermissionReason: 'tv_forgot' }),
  },
];

for (const width of [320, 360, 390]) {
  for (const scheme of ['light', 'dark'] as const) {
    test(`cada aviso cabe inteiro por cima do cabeçalho, sem mexer no controle (${width} px, ${scheme})`, async ({
      page,
    }, info) => {
      await page.setViewportSize({ width, height: 664 });
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
      await openTv(page);
      const control = page.locator('app-tv-control');
      const quiet = (await control.boundingBox())!;
      const head = (await page.locator('.head').boundingBox())!;
      const back = (await page.locator('.head .back').boundingBox())!;
      const status = page.locator('.head app-status-indicator button').first();
      // O ponto de estado abre o painel da conexão, e o botão do aviso por cima dele tomaria o toque. Só abaixo de 360 px,
      // onde o texto não caberia, o aviso vai até o desligar.
      const after = (await (width < 360 ? page.locator('.head .power') : status).boundingBox())!;

      for (const { label, button, raise } of CASES) {
        await raise(page);
        await expect(line(page).locator('.label'), label).toHaveText(label);
        const lines = await line(page)
          .locator('.label')
          .evaluate((el) => {
            const range = document.createRange();
            range.selectNodeContents(el);
            const { height } = range.getBoundingClientRect();
            return Math.round(height / parseFloat(getComputedStyle(el).lineHeight));
          });
        expect(lines, label).toBeLessThanOrEqual(2);
        expect(await cutOf(line(page).locator('.label')), label).toBeLessThanOrEqual(0);

        const box = (await line(page).boundingBox())!;
        // Na altura do cabeçalho, entre o voltar e o ponto de estado, e sem tocar nos atalhos.
        expect(box.y + box.height / 2, label).toBeCloseTo(head.y + head.height / 2, 0);
        expect(box.y + box.height, label).toBeLessThanOrEqual(quiet.y);
        expect(box.x, label).toBeGreaterThanOrEqual(back.x + back.width);
        expect(box.x + box.width, label).toBeLessThanOrEqual(after.x);
        expect(await control.boundingBox(), label).toEqual(quiet);

        // O menu fica por baixo do aviso, mas o toque ainda é dele.
        await page.getByRole('button', { name: 'Mais opções' }).click({ trial: true });

        const buttons = line(page).getByRole('button');
        if (button) {
          await expect(buttons.first(), label).toHaveAccessibleName(button);
          const target = (await buttons.first().boundingBox())!;
          expect(Math.min(target.width, target.height), label).toBeGreaterThanOrEqual(44);
        } else {
          await expect(buttons, label).toHaveCount(0);
        }
        await expect(line(page).getByRole('status'), label).toContainText(label);
        await expectNoHorizontalScroll(page);
        await settle(page);
        // Só o aviso: atrás dele o controle sem pareamento fica apagado e inerte de propósito.
        const { violations } = await new AxeBuilder({ page }).include('.tv-notice').analyze();
        expect(
          violations.map((v) => v.id),
          label,
        ).toEqual([]);
        await screenshot(
          page,
          `test-results/tv-notice-line/${width}-${scheme}-${CASES.findIndex((c) => c.label === label)}-${info.project.name}.png`,
        );
        // De volta ao começo: o aviso sai e nada se mexe.
        await send(page, { adbPermission: 'granted' });
        await expect(line(page), label).toHaveCount(0);
        expect(await control.boundingBox(), label).toEqual(quiet);
      }
    });
  }
}

/** O aviso mais comprido com a ação e o "Agora Não" ao lado: o que deixa menos lugar para o texto. */
async function raiseFailureWithTwoButtons(page: Page, width: number): Promise<void> {
  await page.setViewportSize({ width, height: 664 });
  await openTv(page);
  tv.commandFailure = {
    status: 502,
    kind: 'command-failed',
    extra: { agentError: 'adb_unauthorized' },
  };
  await page.getByRole('button', { name: 'Atalho 1', exact: true }).click();
  await expect(line(page).locator('.label')).toHaveText('Aceite na TV');
  // O pedido falha por outro motivo.
  tv.commandFailure = { status: 500, kind: 'unexpected' };
  await line(page).getByRole('button', { name: 'Pedir', exact: true }).click();
  await expect(line(page).locator('.label')).toHaveText('Falha ao Conectar');
  await expect(line(page).getByRole('button')).toHaveCount(2);
}

/** Um pouco acima da largura de "Falha ao Conectar" em DejaVu Sans Bold, uma letra de sistema larga, a 15,2 px. */
const WIDE_LABEL_PX = 156;

for (const width of [320, 360, 390]) {
  test(`"Falha ao Conectar" com dois botões também cabe em ${width} px`, async ({ page }) => {
    await raiseFailureWithTwoButtons(page, width);
    expect(await cutOf(line(page).locator('.label'))).toBeLessThanOrEqual(0);
  });

  test(`com uma letra de sistema larga os dois botões ainda deixam o texto inteiro em ${width} px`, async ({
    page,
  }) => {
    await raiseFailureWithTwoButtons(page, width);
    // A letra depende da máquina: o espaço entre as letras leva o texto e o botão à largura da letra larga em qualquer uma.
    await line(page).evaluate((notice, wide) => {
      const label = notice.querySelector<HTMLElement>('.label')!;
      const range = document.createRange();
      range.selectNodeContents(label);
      // A largura numa linha só, e a da letra larga no tamanho que o aviso usa aqui (a medida é a de 15,2 px).
      label.style.whiteSpace = 'nowrap';
      const size = parseFloat(getComputedStyle(label).fontSize);
      const missing = (wide * size) / 15.2 - range.getBoundingClientRect().width;
      label.style.whiteSpace = '';
      const spacing = `${Math.max(0, missing / label.textContent!.length)}px`;
      label.style.letterSpacing = spacing;
      notice.querySelector<HTMLElement>('.act')!.style.letterSpacing = spacing;
    }, WIDE_LABEL_PX);
    expect(await cutOf(line(page).locator('.label'))).toBeLessThanOrEqual(0);
    for (const button of await line(page).getByRole('button').all()) {
      const target = (await button.boundingBox())!;
      expect(Math.min(target.width, target.height)).toBeGreaterThanOrEqual(44);
    }
  });
}

test('"Ver" abre a instrução inteira, e "Ok" cala o aviso', async ({ page }) => {
  await openTv(page);
  await send(page, { wakeHints: ['screenless_off'] });
  await line(page).getByRole('button', { name: 'Ver', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Ajuste a TV' });
  await expect(dialog).toContainText('Screenless service');
  await expectNoA11yViolations(page);
  await dialog.getByRole('button', { name: 'Ok', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(line(page)).toHaveCount(0);
});

test('com um painel aberto a falha aparece por cima dele, na mesma linha', async ({ page }) => {
  await openTv(page);
  await page.getByRole('button', { name: 'Mais opções', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Mais opções' });
  await expect(dialog).toBeVisible();
  // Três teclas que o PC descartou por atraso; o clique é do teste, porque o painel cobre as teclas.
  tv.commandFailure = {
    status: 502,
    kind: 'command-failed',
    extra: { agentError: 'expired' },
  };
  await page.evaluate(() => {
    const mute = document.querySelector<HTMLElement>('app-tv-control [aria-label="Mudo"]')!;
    for (let i = 0; i < 3; i++) mute.click();
  });
  await expect(line(page).locator('.label')).toHaveText('Toque de Novo');
  expect(await line(page).evaluate((el) => el.matches(':popover-open'))).toBe(true);
  await expect(dialog.getByRole('alert')).toHaveText('Algumas teclas foram ignoradas.');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
});

/** As duas faixas que falam da sessão: a do app, no alto, e a linha da TV. */
const strip = (page: Page) => page.locator('app-session-notice .notice');

for (const width of [320, 390]) {
  test(`a sessão a confirmar aparece só na linha da TV e volta à faixa do app nas outras telas (${width} px)`, async ({
    context,
    page,
  }) => {
    await page.setViewportSize({ width, height: 664 });
    await page.clock.install();
    await openTv(page);
    // A sessão vence e não se renova, com a TV ainda respondendo: passado o silêncio de uma queda, só a linha fala.
    identity.offline = true;
    await expect(async () => {
      await page.clock.fastForward(60_000);
      await expect(line(page).locator('.label')).toHaveText('Sessão a Confirmar', { timeout: 500 });
    }).toPass();
    await expect(line(page).getByRole('status')).toContainText('nada foi apagado');
    await expect(strip(page)).toHaveCount(0);
    expect(await cutOf(line(page).locator('.label'))).toBeLessThanOrEqual(0);
    await expectNoHorizontalScroll(page);

    // Sem rede os dois teriam o que dizer: só o mais urgente aparece.
    await context.setOffline(true);
    await expect(line(page).locator('.label')).toHaveText('Sem Conexão');
    await expect(page.locator('.tv-notice .label')).toHaveCount(1);
    await expect(strip(page)).toHaveCount(0);

    await context.setOffline(false);
    await page.locator('.head .back').click();
    await expect(strip(page)).toBeVisible();
  });
}
