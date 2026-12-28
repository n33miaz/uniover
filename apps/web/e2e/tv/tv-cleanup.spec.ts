import AxeBuilder from '@axe-core/playwright';
import { Locator, Page } from '@playwright/test';
import { IdentityMock, OWNER, mockIdentityApi } from '../auth/identity-mock';
import { expect, expectNoHorizontalScroll, screenshot, test } from '../fixtures';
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

let identity: IdentityMock;
let tv: TvMock;

test.beforeEach(async ({ context, page }) => {
  identity = await mockIdentityApi(context);
  tv = await mockTvApi(context, identity);
  await installFakeEventSource(page);
});

async function signIn(page: Page) {
  await page.goto('/entrar');
  await page.getByLabel('E-mail').fill(OWNER.email);
  await page.getByLabel('Senha', { exact: true }).fill(OWNER.password);
  await page.getByRole('button', { name: 'Entrar', exact: true }).click();
  await expect(page).toHaveURL(/\/$/);
}

async function openTv(page: Page, path = '/tv') {
  await signIn(page);
  await page.goto(path);
  await waitForTvStream(page, tv);
  await emitSse(page, 'tv.state', tv.state);
  await emitSse(page, 'tv.shortcuts', tv.shortcuts);
}

async function expectNoSeriousViolations(page: Page) {
  const { violations } = await new AxeBuilder({ page }).analyze();
  const serious = violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  expect(serious.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' '))}`)).toEqual([]);
}

async function expectTargetSize(locator: Locator, min = 44) {
  const box = await locator.boundingBox();
  expect(box, 'alvo sem caixa na tela').not.toBeNull();
  expect(box!.width, 'largura do alvo').toBeGreaterThanOrEqual(min - 0.5);
  expect(box!.height, 'altura do alvo').toBeGreaterThanOrEqual(min - 0.5);
}

const button = (root: Page | Locator, name: string) =>
  root.getByRole('button', { name, exact: true });
const menuDialog = (page: Page) => page.getByRole('dialog', { name: 'Mais opções' });

async function openMenu(page: Page) {
  await button(page, 'Mais opções').click();
  await expect(menuDialog(page)).toBeVisible();
}

/** Espera as animações e transições que têm fim acabarem: axe e print só valem com tudo parado. */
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

const sendState = (page: Page, change: Partial<MockTvState>) =>
  emitSse(page, 'tv.state', { ...HOT_STATE, ...change });

test.describe('limpar a TV', () => {
  const cleanTile = (page: Page) => menuDialog(page).getByRole('button', { name: /^Limpa/ });
  const cleanSheet = (page: Page) => page.getByRole('dialog', { name: 'Limpar a TV?' });
  /** O resultado do pedido, que só o leitor de tela ouve (o menu já saiu). */
  const notice = (page: Page) =>
    page.locator('app-tv-page > .tv > p[role="status"].ui-visually-hidden').last();

  /** O caminho de quem usa a tela: abre o menu e toca em Limpar; o menu sai e a folha de confirmação abre. */
  async function openCleanSheet(page: Page) {
    await openMenu(page);
    await cleanTile(page).click();
    await expect(cleanSheet(page)).toBeVisible();
    await expect(menuDialog(page)).toHaveCount(0);
  }
  async function clean(page: Page) {
    await openCleanSheet(page);
    await cleanSheet(page).getByRole('button', { name: 'Limpar', exact: true }).click();
    await expect(cleanSheet(page)).toHaveCount(0);
  }

  test('com o interruptor da TV ligado, a folha diz que fecha apps em segundo plano e poupa o da frente', async ({
    page,
  }) => {
    tv.tvs = [
      {
        id: '55555555-5555-4555-8555-555555555555',
        name: 'Sala',
        isDefault: true,
        agentSlug: 'pc-sala',
        kind: 'android',
        online: true,
        capabilities: ['tv.remote', 'tv.kind.android', 'tv.adb'],
        allowBackgroundAppClosing: true,
      },
    ];
    await openTv(page);
    await openCleanSheet(page);
    await expect(
      cleanSheet(page).getByText(
        'Fecha os apps em segundo plano e libera memória. O app que está passando agora continua aberto, e a conexão com o controle também.',
      ),
    ).toBeVisible();
  });

  test('o botão do menu confirma pela folha, o pedido sai uma vez e o resultado volta como aviso da tela', async ({
    page,
  }, info) => {
    await openTv(page);
    await openMenu(page);
    await expect(cleanTile(page)).toHaveAccessibleName('Limpar');
    await expectTargetSize(cleanTile(page));
    await page.keyboard.press('Escape');
    await expect(menuDialog(page)).toHaveCount(0);

    await openCleanSheet(page);
    const sheet = cleanSheet(page);
    await settleMotion(page);
    await expect(
      sheet.getByText('Libera memória sem fechar nenhum app. A conexão com o controle continua.'),
    ).toBeVisible();
    await expect(sheet.getByRole('button', { name: /fechar|close/i })).toHaveCount(0);
    await expect(sheet.getByRole('button')).toHaveText(['Cancelar', 'Limpar']);
    await settleMotion(page);
    await expectNoHorizontalScroll(page);
    await expectNoSeriousViolations(page);
    await screenshot(page, `test-results/tv-cleanup-sheet-${info.project.name}.png`);

    // Cancelar e Esc não mandam nada, e o foco volta aos três pontos, de onde a limpeza veio.
    await sheet.getByRole('button', { name: 'Cancelar' }).click();
    await expect(sheet).toHaveCount(0);
    await expect(button(page, 'Mais opções')).toBeFocused();
    await openCleanSheet(page);
    await page.keyboard.press('Escape');
    await expect(sheet).toHaveCount(0);
    expect(tv.count('/cleanup')).toBe(0);

    await clean(page);
    await expect.poll(() => tv.count('/cleanup')).toBe(1);
    await expect(notice(page)).toHaveText('TV limpa.');
    await expect(notice(page)).toHaveAttribute('role', 'status');
    await expectNoHorizontalScroll(page);
    await screenshot(page, `test-results/tv-cleanup-result-${info.project.name}.png`);
    expect(tv.keysSent()).toEqual([]);
  });

  test('a folha mostra a última limpeza, que antes ficava no painel de apps', async ({ page }) => {
    await openTv(page);
    await clean(page);
    await expect(notice(page)).toHaveText('TV limpa.');
    await openCleanSheet(page);
    await expect(cleanSheet(page).locator('.last')).toContainText('Limpeza feita às');
  });

  test('enquanto limpa mostra "Limpando…", segue um pedido por vez e o resto do controle funciona', async ({
    page,
  }, info) => {
    let release!: () => void;
    tv.cleanupGate = new Promise<void>((resolve) => (release = resolve));
    await openTv(page);
    await clean(page);

    // O menu diz o que acontece, e o botão fica apagado.
    await openMenu(page);
    await expect(cleanTile(page)).toHaveAccessibleName('Limpando…');
    await expect(cleanTile(page)).toHaveAttribute('aria-disabled', 'true');
    await screenshot(page, `test-results/tv-cleanup-running-${info.project.name}.png`);

    // Um segundo toque não abre a folha nem manda outro pedido (o Playwright trata aria-disabled como desabilitado e
    // esperaria para sempre: o toque é forçado).
    await cleanTile(page).click({ force: true });
    await expect(cleanSheet(page)).toHaveCount(0);
    await expect(menuDialog(page)).toBeVisible();
    expect(tv.count('/cleanup')).toBe(1);

    // O controle de trás segue: fecha o menu e manda uma tecla com a limpeza ainda esperando.
    await page.keyboard.press('Escape');
    await expect(menuDialog(page)).toHaveCount(0);
    await button(page, 'Aumentar o volume').click();
    await expect.poll(() => tv.keysSent()).toContain('VOLUME_UP');

    release();
    await expect(page.getByText('TV limpa.')).toBeVisible();
    expect(tv.count('/cleanup')).toBe(1);
  });

  test('uma limpeza sem etapas falhas vira só "TV limpa."; com etapas falhas abre a folha de ajuda', async ({
    page,
  }) => {
    await openTv(page);
    tv.cleanupResult = { ...tv.cleanupResult, closedApps: 1, freedMb: null };
    await clean(page);
    await expect(notice(page)).toHaveText('TV limpa.');

    tv.cleanupResult = { ...tv.cleanupResult, closedApps: 0, freedMb: 2, failedSteps: ['go-home'] };
    await clean(page);
    const help = page.getByRole('dialog', { name: 'Não Deu Certo' });
    await expect(help).toContainText('A limpeza terminou, mas algumas etapas não deram certo.');
    expect(tv.count('/cleanup')).toBe(2);
  });

  test('cada erro abre a sua folha de ajuda, uma vez só e sem repetir o pedido', async ({
    page,
  }) => {
    await openTv(page);
    const help = (title: string) => page.getByRole('dialog', { name: title });
    const closeHelp = async (title: string) => {
      await help(title).getByRole('button', { name: 'Fechar' }).click();
      await expect(help(title)).toHaveCount(0);
    };

    tv.commandFailure = {
      status: 502,
      kind: 'command-failed',
      extra: { agentError: 'adb_unreachable' },
    };
    await clean(page);
    await expect(help('TV Fora do Ar').getByRole('alert')).toHaveText(
      'A TV não respondeu. Veja se está ligada.',
    );
    await closeHelp('TV Fora do Ar');

    tv.commandFailure = { status: 504, kind: 'agent-timeout' };
    await clean(page);
    await expect(help('Sem Resposta').getByRole('alert')).toHaveText(
      'A limpeza demorou. Confira a TV.',
    );
    await closeHelp('Sem Resposta');

    tv.commandFailure = { status: 409, kind: 'cleanup-in-progress' };
    await clean(page);
    await expect(help('Em Andamento').getByRole('alert')).toHaveText(
      'A limpeza já está em andamento.',
    );
    await closeHelp('Em Andamento');

    tv.commandFailure = { status: 429, kind: 'rate-limited', headers: { 'Retry-After': '5' } };
    await clean(page);
    await expect(help('Toques Demais').getByRole('alert')).toHaveText(
      'Toques demais. Espere um pouco.',
    );
    await closeHelp('Toques Demais');
    expect(tv.count('/cleanup')).toBe(4);

    // Depois do erro dá para pedir de novo.
    tv.commandFailure = null;
    await clean(page);
    await expect(notice(page)).toHaveText('TV limpa.');
    expect(tv.count('/cleanup')).toBe(5);
  });

  test('sem o agente o botão fica apagado mas focável, e o toque não abre nada nem pede nada', async ({
    page,
  }) => {
    await openTv(page);
    await sendState(page, { agentOnline: false, connection: 'disconnected', volume: null });
    await openMenu(page);
    const tile = cleanTile(page);
    await expect(tile).toHaveAttribute('aria-disabled', 'true');
    // Apagado, não `disabled`: o atributo nativo segue ausente (o Playwright confunde os dois em toBeDisabled).
    expect(await tile.evaluate((el) => (el as HTMLButtonElement).disabled)).toBe(false);
    await expect(tile).toHaveCSS('opacity', '0.55');
    await tile.focus();
    await expect(tile).toBeFocused();
    await tile.click({ force: true });
    await expect(cleanSheet(page)).toHaveCount(0);
    await expect(menuDialog(page)).toBeVisible();
    expect(tv.count('/cleanup')).toBe(0);
  });
});
