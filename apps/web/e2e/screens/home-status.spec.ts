import { Page } from '@playwright/test';
import { IdentityMock, OWNER, OWNER_ID, mockIdentityApi } from '../auth/identity-mock';
import { expect, expectNoHorizontalScroll, screenshot, test } from '../fixtures';
import {
  HOT_STATE,
  MockTvState,
  TvMock,
  emitSse,
  installFakeEventSource,
  mockTvApi,
  openStreams,
  sseUrls,
} from '../tv/tv-mock';
import { type HomePc, mockHomeDevices } from '../home/home-devices';
import { expectNoA11yViolations, settle, smallTargets } from './screen-helpers';
import { TV_LIST_URL } from '../tv-list-url';

// A API é simulada pelas rotas do Playwright, que não enxergam o que passa pelo service worker.
test.use({ serviceWorkers: 'block' });

const SCHEMES = ['light', 'dark'] as const;
type Scheme = (typeof SCHEMES)[number];

const AGENT_OFF: MockTvState = {
  power: 'unknown',
  volume: null,
  app: null,
  connection: 'disconnected',
  agentOnline: false,
  updatedAt: HOT_STATE.updatedAt,
};

let identity: IdentityMock;
let tv: TvMock;
let pc: HomePc;

test.beforeEach(async ({ context, page }) => {
  identity = await mockIdentityApi(context);
  identity.loggedIn = true;
  tv = await mockTvApi(context, identity);
  pc = await mockHomeDevices(context, identity, tv);
  await installFakeEventSource(page);
});

async function openHome(page: Page, scheme: Scheme) {
  await page.emulateMedia({ colorScheme: scheme });
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 })).toContainText(
    OWNER.displayName.split(' ')[0],
  );
  // O fluxo abre junto da primeira leitura do estado.
  await expect.poll(() => sseUrls(page)).toEqual(['/api/v1/tv/events']);
}

const indicator = (page: Page) => page.locator('.agent-status');

/** O ícone do UniOver é sempre um quadrado de 24 px (largura igual à altura), em qualquer estado. */
async function expectMark(page: Page) {
  const shape = await indicator(page).evaluate((mark) => {
    const { width, height } = mark.getBoundingClientRect();
    return { width, height };
  });
  expect(shape.width).toBe(24);
  expect(shape.height).toBe(24);
  // A engrenagem do outro lado tem o mesmo tamanho, para as duas ficarem alinhadas ao título.
  const gear = await page
    .locator('.hero-settings app-home-glyph')
    .evaluate(
      (glyph) => glyph.getBoundingClientRect().toJSON() as { width: number; height: number },
    );
  expect({ width: gear.width, height: gear.height }).toEqual({ width: 24, height: 24 });
}
const stateReads = () =>
  tv.requests.filter((request) => request.method === 'GET' && request.path === '/tvs').length;

function printPath(info: { project: { name: string } }, state: string, scheme: Scheme) {
  return `test-results/home-status/home-${state}-${info.project.name}-${scheme}.png`;
}

test.describe('Início: estado real da casa', () => {
  for (const scheme of SCHEMES) {
    test(`TV conectada no tema ${scheme}: bolinha, print e acessibilidade`, async ({
      page,
    }, info) => {
      await openHome(page, scheme);
      await expect(indicator(page)).toHaveAttribute('aria-label', '1 TV conectada');
      await expect(indicator(page)).toHaveAttribute('title', '1 TV conectada');
      await expect(indicator(page)).toHaveClass(/\bok\b/);
      await expectMark(page);

      const tvCard = page.locator('article[data-module="tv"]');
      await expect(tvCard.locator('app-home-soon-badge')).toHaveCount(0);
      await expect(tvCard.locator('.desc, .card-action')).toHaveCount(0);
      await expect(tvCard.locator('a.card-link')).toHaveAttribute(
        'aria-label',
        'TV: Abrir controle',
      );
      await expect(page.locator('li.widget:has(article[data-module="tv"])')).not.toHaveClass(
        /\bwide\b/,
      );
      await expect(page.locator('li.widget:has(article[data-module="training"])')).not.toHaveClass(
        /\bwide\b/,
      );
      await settle(page);
      await expectNoHorizontalScroll(page);
      await screenshot(page, printPath(info, 'agent-on', scheme));
      expect(await smallTargets(page)).toEqual([]);
      await expectNoA11yViolations(page);
    });

    test(`nada conectado no tema ${scheme}: bolinha, print e acessibilidade`, async ({
      page,
    }, info) => {
      tv.state = { ...AGENT_OFF };
      await openHome(page, scheme);
      await expect(indicator(page)).toHaveAttribute('aria-label', 'Nenhuma TV conectada');
      await expect(indicator(page)).toHaveAttribute('title', 'Nenhuma TV conectada');
      await expect(indicator(page)).toHaveClass(/\bwarn\b/);
      await expectMark(page);
      await settle(page);
      await expectNoHorizontalScroll(page);
      await screenshot(page, printPath(info, 'agent-off', scheme));
      expect(await smallTargets(page)).toEqual([]);
      await expectNoA11yViolations(page);
    });
  }

  test('sem resposta, a bolinha avisa sem texto visível', async ({ context, page }) => {
    await context.route(TV_LIST_URL, (route) => route.abort('connectionrefused'));
    await openHome(page, 'light');
    await expect(indicator(page)).toHaveAttribute('aria-label', 'Serviço sem resposta');
    await expect(indicator(page)).toHaveAttribute('title', 'Serviço sem resposta');
    await expect(indicator(page)).toHaveClass(/\bwarn\b/);
    await expectMark(page);
    await expect(page.locator('.chips')).toHaveCount(0);
  });

  test('sem resposta as setas giram, e com movimento reduzido ficam paradas', async ({
    context,
    page,
  }) => {
    await context.route(TV_LIST_URL, (route) => route.abort('connectionrefused'));
    await openHome(page, 'light');
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await expect(indicator(page)).toHaveAttribute('data-state', 'reconnecting');
    const turns = () =>
      page
        .locator('.agent-status .arrows')
        .evaluate((arrows) => arrows.getAnimations({ subtree: true }).length);
    await expect.poll(turns).toBe(1);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await expect.poll(turns).toBe(0);
  });

  test('segue o agente em tempo real pelo fluxo, sem exibir o vigia', async ({ page }) => {
    await openHome(page, 'light');
    await expect(indicator(page)).toHaveAttribute('aria-label', '1 TV conectada');
    await emitSse(page, 'tv.state', HOT_STATE);
    tv.state = { ...AGENT_OFF };
    await emitSse(page, 'tv.state', AGENT_OFF);
    await expect(indicator(page)).toHaveAttribute('aria-label', 'Nenhuma TV conectada');
    tv.state = { ...HOT_STATE };
    await emitSse(page, 'tv.state', HOT_STATE);
    await expect(indicator(page)).toHaveAttribute('aria-label', '1 TV conectada');
    await expect(page.getByText(/Vigia/)).toHaveCount(0);
  });

  test('o fluxo só fica aberto com a Início na tela e a leitura volta com ela', async ({
    page,
  }) => {
    await openHome(page, 'light');
    await expect(indicator(page)).toHaveAttribute('aria-label', '1 TV conectada');
    expect(await openStreams(page)).toBe(1);
    const reads = stateReads();
    expect(reads).toBeGreaterThanOrEqual(1);

    await page
      .getByRole('link', { name: /Configurações/ })
      .first()
      .click();
    await expect(page.getByRole('heading', { level: 2, name: 'Você' })).toBeVisible();
    await expect.poll(() => openStreams(page)).toBe(0);

    tv.state = { ...AGENT_OFF };
    await page.getByRole('button', { name: 'Voltar ao Início', exact: true }).click();
    await expect(indicator(page)).toHaveAttribute('aria-label', 'Nenhuma TV conectada');
    expect(await openStreams(page)).toBe(1);
    expect(stateReads()).toBeGreaterThan(reads);
  });

  test('o convidado com a TV liberada vê a bolinha do agente DELE', async ({ page }) => {
    identity.guests.push({
      id: '00000000-0000-4000-8000-000000000061',
      displayName: 'Raphael',
      email: 'raphael@exemplo.com',
      password: 'senha-do-raphael-123',
      createdAt: '2026-10-21T15:00:00Z',
      disabledAt: null,
      permissions: ['module:tv', 'tv:control', 'module:training'],
    });
    identity.role = 'guest';
    tv.state = { ...HOT_STATE, agentLinked: true };
    await page.goto('/');
    await expect(indicator(page)).toHaveAttribute('aria-label', '1 TV conectada');
    await emitSse(page, 'tv.state', tv.state);
    tv.state = { ...AGENT_OFF, agentLinked: true };
    await emitSse(page, 'tv.state', tv.state);
    await expect(indicator(page)).toHaveAttribute('aria-label', 'Nenhuma TV conectada');
  });

  test('com a TV padrão atrás de um PC desligado, outro PC conectado deixa o ícone verde', async ({
    page,
  }) => {
    tv.state = { ...AGENT_OFF };
    Object.assign(pc, { available: true, online: true });
    await openHome(page, 'light');
    await expect(indicator(page)).toHaveAttribute('aria-label', '1 computador conectado');
    await expect(indicator(page)).toHaveAttribute('data-state', 'connected');
    await expectMark(page);
  });

  test('a TV que só o celular alcança acende o ícone, e sem conexão aberta ele não afirma nada', async ({
    context,
    page,
  }) => {
    test.skip(test.info().project.name !== 's23-fe', 'the app is an Android WebView');
    const listed = { id: 't1', name: 'Quarto', isDefault: true, online: false, appOnly: true };
    await context.route(TV_LIST_URL, (route) => route.fulfill({ json: { items: [listed] } }));
    await context.addInitScript(
      ({ key, tvId }) => {
        localStorage.setItem(key, JSON.stringify({ n1: tvId }));
        const calls: string[] = [];
        const native = { id: 'n1', family: 'android', name: 'Quarto', reachable: false };
        const UniOverTv = {
          info: async () => ({ version: 2, needsPermission: false, families: [] }),
          list: async () => ({ tvs: [native] }),
          wake: async () => calls.push('wake'),
          addListener: (name: string, listener: (event: object) => void) => {
            if (name === 'tvState') Object.assign(window, { tellTv: listener });
            return { remove: () => undefined };
          },
        };
        Object.assign(window, { tvCalls: calls, Capacitor: { Plugins: { UniOverTv } } });
      },
      { key: `uniover.tv.phone.${OWNER_ID}`, tvId: listed.id },
    );
    const tell = (reachable: boolean) =>
      page.evaluate(
        (event) => (window as unknown as { tellTv: (e: object) => void }).tellTv(event),
        { id: 'n1', reachable },
      );

    await openHome(page, 'light');
    await expect(indicator(page)).toHaveAttribute('data-state', 'unknown');
    await tell(true);
    await expect(indicator(page)).toHaveAttribute('aria-label', '1 TV conectada');
    await expect(indicator(page)).toHaveAttribute('data-state', 'connected');
    await tell(false);
    await expect(indicator(page)).toHaveAttribute('data-state', 'unknown');
    // The home only listens: calling the TV may put a request on its screen.
    expect(await page.evaluate(() => (window as unknown as { tvCalls: string[] }).tvCalls)).toEqual(
      [],
    );
  });

  test('sem PC nem TV na conta não há bolinha', async ({ page }) => {
    tv.state = { ...AGENT_OFF, agentLinked: false };
    await openHome(page, 'light');
    await expect(indicator(page)).toHaveCount(0);
  });

  test('enquanto a leitura demora a bolinha pulsa suave, e com movimento reduzido fica parada', async ({
    page,
  }) => {
    let release!: () => void;
    tv.stateGate = new Promise<void>((resolve) => (release = resolve));
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.goto('/');
    await expect(indicator(page)).toHaveAttribute(
      'aria-label',
      'Estado dos computadores e TVs ainda não conhecido',
      {
        timeout: 5000,
      },
    );
    const animated = await indicator(page).evaluate((dot) => getComputedStyle(dot).animationName);
    expect(animated).not.toBe('none');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const still = await indicator(page).evaluate((dot) => getComputedStyle(dot).animationName);
    expect(still).toBe('none');
    release();
    await expect(indicator(page)).toHaveAttribute('aria-label', '1 TV conectada');
  });
});
