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
  // O mesmo preparo do tv.spec.ts: números e touchpad ligados para a conta que entrar.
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

async function expectNoVerticalScroll(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollHeight - window.innerHeight,
  );
  expect(overflow, 'a tela não pode rolar na vertical').toBeLessThanOrEqual(0);
}

const button = (root: Page | Locator, name: string) =>
  root.getByRole('button', { name, exact: true });

/** O ponto de estado do cabeçalho (um botão) e o painelzinho que ele abre. */
const statusDot = (page: Page, title?: string) =>
  page.getByRole('button', {
    name: title ? `Estado do controle: ${title}` : /^Estado do controle:/,
  });

const statusPanel = (page: Page) => page.locator('app-status-indicator .panel');

/** O estado do mock com o PC desligado, como a API o manda depois da graça de presença: com o "desde quando". */
const PC_OFF_STATE: MockTvState = {
  ...HOT_STATE,
  agentOnline: false,
  connection: 'disconnected',
  volume: null,
  offlineSince: '2026-10-28T22:24:00Z',
};

test.describe('verde primeiro e por último', () => {
  /** Segura as leituras do estado e dos atalhos; o teste solta quando quiser. */
  function holdReads() {
    let releaseState!: () => void;
    let releaseShortcuts!: () => void;
    tv.stateGate = new Promise<void>((resolve) => (releaseState = resolve));
    tv.shortcutsGate = new Promise<void>((resolve) => (releaseShortcuts = resolve));
    return {
      release: () => {
        releaseState();
        releaseShortcuts();
      },
    };
  }
  const openWithoutReads = async (page: Page) => {
    await signIn(page);
    await page.goto('/tv');
    await waitForTvStream(page, tv);
  };

  test('sem leitura ainda: o ponto é verde, os botões funcionam e o toque sai', async ({
    page,
  }) => {
    const reads = holdReads();
    await openWithoutReads(page);
    const trigger = statusDot(page, 'Reconectando…');
    await expect(trigger).toHaveAttribute('data-phase', 'connecting');
    await expect(button(page, 'OK')).toBeEnabled();
    const before = tv.keysSent().length;
    await button(page, 'Voltar').click();
    await expect.poll(() => tv.keysSent().slice(before)).toEqual(['BACK']);
    // O mesmo verde do "conectada": quem olha não vê falha nenhuma.
    const waiting = await trigger.locator('svg .fill').evaluate((el) => getComputedStyle(el).fill);
    reads.release();
    await emitSse(page, 'tv.state', tv.state);
    await expect(statusDot(page, 'Conectada')).toBeVisible();
    const ready = await statusDot(page, 'Conectada')
      .locator('svg .fill')
      .evaluate((el) => getComputedStyle(el).fill);
    expect(waiting).toBe(ready);
    await expect(page.locator('.seal')).toHaveCount(0);
  });

  test('o esqueleto da TV: só atalhos e nível do volume, depois da espera curta; o anel já funciona', async ({
    page,
  }, info) => {
    const reads = holdReads();
    await openWithoutReads(page);
    await expect(page.locator('.top .waiting .ui-skeleton')).toHaveCount(4);
    await expect(page.locator('.level-skeleton')).toBeVisible();
    // Parado enquanto carrega: as formas não brilham; o ponto de estado também fica parado.
    const still = (selector: string) =>
      page
        .locator(selector)
        .evaluateAll((els) => els.map((el) => getComputedStyle(el).animationName));
    expect(new Set(await still('.top .waiting .ui-skeleton'))).toEqual(new Set(['none']));
    expect(await still('.level-skeleton')).toEqual(['none']);
    await expect(page.locator('app-status-dot .spin')).toHaveCount(0);
    // Só o que depende de dados: o anel direcional e os botões já são os de verdade, e o toque no OK sai.
    await expect(page.locator('app-directional-ring')).toBeVisible();
    await expect(page.locator('app-directional-ring .ui-skeleton')).toHaveCount(0);
    await expect(button(page, 'OK')).toBeEnabled();
    await expect(button(page, 'Desligar a TV').locator('.ui-skeleton')).toHaveCount(0);
    const before = tv.keysSent().length;
    await button(page, 'OK').click();
    await expect.poll(() => tv.keysSent().slice(before)).toEqual(['OK']);
    await expectNoHorizontalScroll(page);
    await expectNoVerticalScroll(page);
    await screenshot(page, `test-results/tv-shimmer-${info.project.name}.png`);

    reads.release();
    await emitSse(page, 'tv.state', tv.state);
    await emitSse(page, 'tv.shortcuts', tv.shortcuts);
    await expect(page.locator('.ui-skeleton')).toHaveCount(0);
    await expect(page.locator('.shortcuts .shortcut').first()).toBeVisible();
  });

  test('nunca em laço: sem resposta no prazo o esqueleto sai e aparece "Sem Resposta" com "Tentar de Novo"', async ({
    page,
  }) => {
    test.setTimeout(60_000);
    const reads = holdReads();
    await openWithoutReads(page);
    await expect(page.locator('.level-skeleton')).toBeVisible();
    await expect(statusDot(page, 'Sem Resposta')).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('.ui-skeleton')).toHaveCount(0);
    // Sem leitura a linha de aviso oferece tentar de novo, e os botões do controle seguem ativos.
    const retry = page
      .locator('.tv-notice.shown')
      .getByRole('button', { name: 'Tentar', exact: true });
    await expect(retry).toBeVisible();
    await expect(button(page, 'OK')).toBeEnabled();
    await expectNoSeriousViolations(page);

    // As leituras novas passam; as velhas seguem presas até o fim (soltá-las antes faria a tela se curar sozinha).
    tv.stateGate = null;
    tv.shortcutsGate = null;
    await retry.click();
    await expect(statusDot(page, 'Conectada')).toBeVisible();
    await expect(page.locator('.tv-notice.shown')).toHaveCount(0);
    reads.release();
  });

  test('um 503 "reconectando" não é falha: o ponto segue verde e o aviso diz que está reconectando', async ({
    page,
  }) => {
    await openTv(page);
    tv.commandFailure = { status: 503, kind: 'agent-offline', extra: { reconnecting: true } };
    await button(page, 'Aumentar o volume').click();
    await expect(
      page.getByRole('dialog', { name: 'Sem Resposta' }).getByText('O PC está reconectando.'),
    ).toBeVisible();
    await expect(statusDot(page, 'Conectada')).toBeVisible();
    await expect(page.locator('.seal')).toHaveCount(0);
    await expect(button(page, 'OK')).toBeEnabled();
  });

  test('ao voltar do segundo plano lê o estado na hora, e o ponto não pisca vermelho enquanto isso', async ({
    page,
  }) => {
    await openTv(page);
    const states = () =>
      tv.requests.filter((r) => r.method === 'GET' && r.path === '/state').length;
    const before = states();
    tv.stateGate = new Promise<void>(() => undefined);
    await page.evaluate(() => {
      const hide = (value: string) => {
        Object.defineProperty(document, 'visibilityState', { value, configurable: true });
        document.dispatchEvent(new Event('visibilitychange'));
      };
      hide('hidden');
      hide('visible');
    });
    await expect.poll(states).toBeGreaterThan(before);
    await expect(statusDot(page, 'Conectada')).toBeVisible();
    await expect(button(page, 'OK')).toBeEnabled();
    tv.stateGate = null;
  });
});

test.describe('PC Desligado', () => {
  test('o toque no ponto abre o detalhe curto com o "desde quando" e a mesma ação', async ({
    page,
  }) => {
    await openTv(page);
    tv.state = PC_OFF_STATE;
    await emitSse(page, 'tv.state', tv.state);
    await statusDot(page, 'PC Desligado').click();
    await expect(statusPanel(page)).toBeVisible();
    await expect(statusPanel(page).locator('strong')).toContainText(/PC Desligado desde/);
    await expect(statusPanel(page).getByRole('button', { name: 'Tentar de Novo' })).toBeVisible();
  });
});
