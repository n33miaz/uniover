import AxeBuilder from '@axe-core/playwright';
import { Locator, Page } from '@playwright/test';
import { IdentityMock, OWNER, mockIdentityApi } from '../auth/identity-mock';
import { expect, expectNoHorizontalScroll, screenshot, test } from '../fixtures';
import { TvMock, emitSse, installFakeEventSource, mockTvApi, waitForTvStream } from './tv-mock';

// A API é simulada pelas rotas do Playwright, que não enxergam o que passa pelo service worker.
test.use({ serviceWorkers: 'block' });

let identity: IdentityMock;
let tv: TvMock;

test.beforeEach(async ({ context, page }) => {
  identity = await mockIdentityApi(context);
  tv = await mockTvApi(context, identity);
  await installFakeEventSource(page);
  // Números e touchpad são opcionais (Personalizar) e começam desligados; este arquivo prova as três páginas do palco,
  // então liga os dois para a conta que entrar, sem pisar em escolhas que um teste já tenha gravado.
  await page.addInitScript(() => {
    const accountId = localStorage.getItem('uniover.account-id');
    if (!accountId) return;
    const key = `uniover.tv.prefs.v2.${encodeURIComponent(accountId)}`;
    if (localStorage.getItem(key) === null) {
      localStorage.setItem(key, JSON.stringify({ showNumbers: true, showTouchpad: true }));
    }
  });
});

async function signIn(page: Page) {
  await page.goto('/entrar');
  await page.getByLabel('E-mail').fill(OWNER.email);
  await page.getByLabel('Senha', { exact: true }).fill(OWNER.password);
  await page.getByRole('button', { name: 'Entrar', exact: true }).click();
  await expect(page).toHaveURL(/\/$/);
}

/** Entra, abre /tv e entrega o instantâneo que a API manda ao abrir o fluxo (estado e atalhos). */
async function openTv(page: Page, path = '/tv') {
  await signIn(page);
  await page.goto(path);
  await waitForTvStream(page, tv);
  await emitSse(page, 'tv.state', tv.state);
  await emitSse(page, 'tv.shortcuts', tv.shortcuts);
}

function seriousViolations(violations: { id: string; impact?: string | null }[]) {
  return violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`);
}

async function expectNoSeriousViolations(page: Page) {
  const { violations } = await new AxeBuilder({ page }).analyze();
  expect(seriousViolations(violations as never)).toEqual([]);
}

const button = (root: Page | Locator, name: string) =>
  root.getByRole('button', { name, exact: true });

/**
 * Espera as animações e transições que têm fim acabarem (o painel sobe e os azulejos entram em escalonado): axe e print
 * só valem com tudo parado, porque a opacidade a meio caminho muda o contraste medido e o desenho.
 */
async function settleMotion(page: Page) {
  await page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter((animation) => animation.effect?.getComputedTiming().iterations !== Infinity)
        .map((animation) => animation.finished.catch(() => undefined)),
    ),
  );
}

test.describe('desligar', () => {
  test('a folha confirma e o pedido sai uma vez, sem passkey', async ({ page }, info) => {
    await openTv(page);
    await button(page, 'Desligar a TV').click();
    const sheet = page.getByRole('dialog', { name: 'Desligar a TV', exact: true });
    await expect(sheet).toBeVisible();
    await expect(sheet.getByRole('button', { name: /fechar|close/i })).toHaveCount(0);
    await expect(sheet.getByRole('button')).toHaveText(['Desligar', /^Modo Dormir/]);
    await settleMotion(page);
    await screenshot(page, `test-results/tv-power-sheet-${info.project.name}.png`);
    await expectNoSeriousViolations(page);

    // Tocar fora não manda nada.
    await page.mouse.click(5, 5);
    await expect(sheet).toHaveCount(0);
    expect(tv.count('/power/off')).toBe(0);

    // Esc também cancela.
    await button(page, 'Desligar a TV').click();
    await expect(sheet).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(sheet).toHaveCount(0);
    expect(tv.count('/power/off')).toBe(0);

    await button(page, 'Desligar a TV').click();
    await sheet.getByRole('button', { name: 'Desligar', exact: true }).click();
    await expect(sheet).toHaveCount(0);
    await expect(
      page.getByText('A TV deve desligar. Se o app não a ligar, use o controle original.'),
    ).toBeVisible();
    expect(tv.count('/power/off')).toBe(1);
    expect(tv.keysSent()).not.toContain('POWER');
    expect(identity.requests.some((r) => r.path.startsWith('/step-up'))).toBe(false);
    await expect(page.getByRole('dialog', { name: 'Confirmar com passkey' })).toHaveCount(0);
  });

  for (const width of [360, 768, 1280]) {
    for (const scheme of ['light', 'dark'] as const) {
      test(`a janela fecha no toque e só o botão de energia gira até a TV desligar (${width} px, ${scheme})`, async ({
        page,
      }, info) => {
        await page.setViewportSize({ width, height: 800 });
        await page.emulateMedia({ colorScheme: scheme });
        await openTv(page);
        let answer!: () => void;
        tv.powerOffGate = new Promise<void>((resolve) => (answer = resolve));
        await button(page, 'Desligar a TV').click();
        const sheet = page.getByRole('dialog', { name: 'Desligar a TV', exact: true });
        await sheet.getByRole('button', { name: 'Desligar', exact: true }).click();
        await expect(sheet).toHaveCount(0);

        const power = button(page, 'Desligando a TV');
        await expect(power.locator('.ui-spinner')).toBeVisible();
        await expect(power).toBeFocused();
        await expect(page.locator('.ui-spinner')).toHaveCount(1);
        await expect(page.locator('.tv-notice.shown')).toHaveCount(0);
        await power.dispatchEvent('click');
        await expect(page.getByRole('dialog')).toHaveCount(0);
        await settleMotion(page);
        await screenshot(
          page,
          `test-results/tv-power-spin-off-${width}-${scheme}-${info.project.name}.png`,
        );
        await expectNoHorizontalScroll(page);
        await expectNoSeriousViolations(page);

        answer();
        tv.state = { ...tv.state, power: 'off', link: { version: 1, state: 'tv_off' } };
        await emitSse(page, 'tv.state', tv.state);
        await expect(page.locator('.power .ui-spinner')).toHaveCount(0);
        await expect(
          page.locator('.head').getByRole('button', { name: 'Ligar a TV' }),
        ).toBeVisible();
        expect(tv.count('/power/off')).toBe(1);
      });
    }
  }

  test('se a TV não responde, a folha já fechou, o aviso da tela conta e o botão para de girar', async ({
    page,
  }) => {
    await openTv(page);
    tv.commandFailure = { status: 504, kind: 'agent-timeout' };
    await button(page, 'Desligar a TV').click();
    const sheet = page.getByRole('dialog', { name: 'Desligar a TV', exact: true });
    await sheet.getByRole('button', { name: 'Desligar', exact: true }).click();
    await expect(sheet).toHaveCount(0);
    await expect(page.locator('.tv-notice.shown').getByRole('alert')).toContainText(
      'A TV não respondeu a tempo.',
    );
    await expect(page.locator('.power .ui-spinner')).toHaveCount(0);
    expect(tv.count('/power/off')).toBe(1);
  });
});

test.describe('desligar com leitura', () => {
  /** A única TV da conta, cujo agente declara o desligamento com leitura (o servidor manda as capacidades). */
  const SAFE_TV = {
    id: '33333333-3333-4333-8333-333333333333',
    name: 'Sala',
    isDefault: true,
    agentSlug: 'pc-sala',
    kind: 'android' as const,
    online: true,
    capabilities: ['tv.remote', 'tv.kind.android', 'tv.power.off.v1', 'tv.key.v3'],
  };
  const sheetOf = (page: Page) => page.getByRole('dialog', { name: 'Desligar a TV', exact: true });
  const turnOff = async (page: Page) => {
    await button(page, 'Desligar a TV').click();
    await sheetOf(page).getByRole('button', { name: 'Desligar', exact: true }).click();
  };

  test('com mais de uma TV, o modal não repete o nome: o cabeçalho já diz qual TV', async ({
    page,
  }) => {
    tv.tvs = [
      { ...SAFE_TV },
      { ...SAFE_TV, id: '44444444-4444-4444-8444-444444444444', name: 'Quarto', isDefault: false },
    ];
    await openTv(page);
    await expect(page.locator('.head h1')).toContainText('Sala');
    await button(page, 'Desligar a TV').click();
    await expect(sheetOf(page)).toBeVisible();
    await expect(sheetOf(page).getByText('Para: Sala', { exact: true })).toHaveCount(0);
  });

  test('o agente que declara a capacidade recebe o pedido explícito, e a tela diz que desligou', async ({
    page,
  }, info) => {
    tv.tvs = [{ ...SAFE_TV }];
    await openTv(page);
    await button(page, 'Desligar a TV').click();
    await expect(sheetOf(page)).toBeVisible();
    await settleMotion(page);
    await screenshot(page, `test-results/tv-power-checked-${info.project.name}.png`);
    await expectNoSeriousViolations(page);
    await sheetOf(page).getByRole('button', { name: 'Desligar', exact: true }).click();
    await expect(sheetOf(page)).toHaveCount(0);
    await expect(
      page.getByText('TV desligada. Se o app não a ligar, use o controle original.'),
    ).toBeVisible();
    expect(tv.powerOffModes()).toEqual(['safe']);
    expect(tv.keysSent()).not.toContain('POWER');
  });

  test('a TV que já estava desligada não é erro: o aviso diz que nada foi enviado', async ({
    page,
  }) => {
    tv.tvs = [{ ...SAFE_TV }];
    tv.powerOffOutcome = 'already_off';
    await openTv(page);
    await turnOff(page);
    await expect(sheetOf(page)).toHaveCount(0);
    await expect(page.getByText('A TV já estava desligada.')).toBeVisible();
  });

  test('sem confirmação do agente o aviso da tela conta, e a tecla não é repetida', async ({
    page,
  }) => {
    tv.tvs = [{ ...SAFE_TV }];
    tv.commandFailure = {
      status: 502,
      kind: 'command-failed',
      extra: { agentError: 'uncertain' },
    };
    await openTv(page);
    await turnOff(page);
    await expect(sheetOf(page)).toHaveCount(0);
    await expect(page.locator('.tv-notice.shown').getByRole('alert')).toContainText(
      'Veja se a TV desligou.',
    );
    expect(tv.powerOffModes()).toEqual(['safe']);
  });

  test('agente sem a capacidade segue com o pedido de antes, sem corpo', async ({ page }) => {
    tv.tvs = [{ ...SAFE_TV, capabilities: ['tv.remote', 'tv.kind.android', 'tv.key.v3'] }];
    await openTv(page);
    await button(page, 'Desligar a TV').click();
    await expect(sheetOf(page)).not.toContainText('O app só desliga se a TV estiver ligada');
    await sheetOf(page).getByRole('button', { name: 'Desligar', exact: true }).click();
    await expect(
      page.getByText('A TV deve desligar. Se o app não a ligar, use o controle original.'),
    ).toBeVisible();
    expect(tv.powerOffModes()).toEqual([null]);
  });
});
