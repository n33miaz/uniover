import { Page, TestInfo } from '@playwright/test';
import { GUEST, IdentityMock, mockIdentityApi } from '../auth/identity-mock';
import { expect, expectNoHorizontalScroll, screenshot, test } from '../fixtures';
import { expectNoA11yViolations, settle, smallTargets } from '../screens/screen-helpers';
import { installFakeEventSource, mockTvApi } from '../tv/tv-mock';
import { SystemMock, defaultCapacity, mockSystemApi } from './system-mock';

// A API é simulada pelas rotas do Playwright, que não enxergam o que passa pelo service worker.
test.use({ serviceWorkers: 'block' });

const SCHEMES = ['light', 'dark'] as const;
type Scheme = (typeof SCHEMES)[number];

let identity: IdentityMock;
let system: SystemMock;

test.beforeEach(async ({ context, page }) => {
  identity = await mockIdentityApi(context);
  identity.loggedIn = true;
  await mockTvApi(context, identity);
  // Depois do mock da TV: a rota registrada por último vence, e a configuração mora sob o mesmo prefixo.
  system = await mockSystemApi(context, identity);
  await installFakeEventSource(page);
});

/** Abre Sistema e espera o cartão de Capacidade (ou o seu erro) aparecer. */
async function open(page: Page, scheme: Scheme = 'light') {
  // Movimento reduzido: as animações de entrada saem do caminho e o axe mede as cores finais.
  await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
  await page.goto('/ajustes/sistema');
  await expect(page.getByRole('heading', { level: 1, name: 'Sistema' })).toBeVisible();
  await expect(page.getByRole('heading', { level: 2, name: 'Capacidade' })).toBeVisible();
}

const card = (page: Page) => page.locator('app-system-capacity-section');
const meters = (page: Page) => card(page).locator('.meter');

/** O roteiro de toda tela: sem rolagem de lado, print, alvos de 44 px e o axe sem nenhuma violação. */
async function check(page: Page, info: TestInfo, name: string, scheme: Scheme) {
  await settle(page);
  await expectNoHorizontalScroll(page);
  await screenshot(page, `test-results/capacity/${name}-${info.project.name}-${scheme}.png`, {
    fullPage: true,
  });
  expect(await smallTargets(page)).toEqual([]);
  await expectNoA11yViolations(page);
}

test.describe('Configurações > Sistema > Capacidade', () => {
  test('não mostra a capacidade nem consulta a API para um convidado', async ({ page }) => {
    identity.guests.push({
      ...GUEST,
      id: '00000000-0000-4000-8000-000000000050',
      createdAt: '2026-10-31T09:00:00Z',
      disabledAt: null,
    });
    identity.role = 'guest';

    const capacityRequests: string[] = [];
    page.on('request', (request) => {
      if (/^\/api\/v1\/identity\/capacity(?:\/|$)/.test(new URL(request.url()).pathname)) {
        capacityRequests.push(request.url());
      }
    });

    await page.goto('/ajustes/sistema');
    await expect(page).toHaveURL('/');
    await expect(page.getByRole('heading', { level: 1 })).toContainText(GUEST.displayName);
    await expect(page.getByRole('heading', { level: 2, name: 'Capacidade' })).not.toBeVisible();
    expect(capacityRequests).toEqual([]);
  });

  for (const scheme of SCHEMES) {
    test(`mostra banco, memória e horas do mês com a faixa e o rótulo Estimado, no tema ${scheme}`, async ({
      page,
    }, info) => {
      await open(page, scheme);

      await expect(meters(page)).toHaveCount(3);
      await expect(meters(page).nth(0)).toContainText('Dados');
      await expect(meters(page).nth(0)).toContainText('14,7 MB de 1 GB');
      await expect(meters(page).nth(0)).toContainText('1,4% · Folga');
      await expect(meters(page).nth(0)).toHaveAttribute('data-band', 'green');
      await expect(meters(page).nth(1)).toContainText('180 MB de 512 MB');
      await expect(meters(page).nth(2)).toContainText('684 h de 750 h');
      await expect(meters(page).nth(2)).toContainText('Informativo');
      await expect(meters(page).nth(2)).toHaveAttribute('data-band', 'neutral');
      // Todas as três leituras do cartão são estimativas ou limites de nota: cada uma diz isso.
      await expect(card(page).locator('.meter .tag')).toHaveText([
        'Estimado',
        'Estimado',
        'Estimado',
      ]);
      await expect(card(page)).toContainText('Não medido');
      await expect(card(page).locator('.tables li').first()).toContainText('tv.command_audit');
      await check(page, info, 'capacity', scheme);
    });
  }

  test('com mais de um serviço no workspace as horas ficam vermelhas e dizem a projeção', async ({
    page,
  }) => {
    const base = defaultCapacity();
    system.capacity = {
      ...base,
      server: {
        ...base.server,
        monthHours: 1000,
        hoursPercent: 133,
        hoursBand: 'red',
        hoursProjected: 1488,
        servicesInWorkspace: 2,
      },
    };
    await open(page);

    await expect(meters(page).nth(2)).toHaveAttribute('data-band', 'red');
    await expect(meters(page).nth(2)).toContainText('Crítico');
    await expect(meters(page).nth(2)).toContainText('Projeção do mês: 1488 h');
  });

  test('mostra a tendência e quando o banco chega a 50% e 80%', async ({ page }) => {
    await open(page);

    await expect(card(page).locator('svg.spark polyline')).toBeVisible();
    await expect(card(page).locator('.rate')).toContainText('por dia');
    await expect(card(page).locator('.when dd')).toHaveText(['Mais de 2 anos', 'Mais de 2 anos']);
  });

  test('mostra a série sem crescimento e as previsões para os dois limites', async ({ page }) => {
    const base = defaultCapacity();
    const bytes = 700 * 1024 * 1024;
    system.capacity = {
      ...base,
      database: {
        ...base.database,
        bytes,
        percent: (bytes / base.database.limitBytes) * 100,
        band: 'amber',
      },
      growth: {
        points: [
          { day: '2026-10-30', bytes },
          { day: '2026-10-31', bytes },
        ],
        bytesPerDay: 0,
        daysToAmber: 0,
        daysToRed: null,
        state: 'flat',
      },
    };
    await open(page);

    const chart = card(page).locator('svg.spark');
    await expect(chart).toBeVisible();
    await expect(chart.locator('polyline')).toHaveAttribute('points', '0.0,20.0 200.0,20.0');
    await expect(card(page).locator('.rate')).toHaveText('Sem crescimento');
    await expect(card(page).locator('.when dd')).toHaveText(['Já passou', 'Sem data']);
  });

  test('com poucas amostras pede mais dias em vez de inventar uma tendência', async ({ page }) => {
    system.capacity = {
      ...defaultCapacity(),
      growth: {
        points: [{ day: '2026-10-31', bytes: 15_400_000 }],
        bytesPerDay: null,
        daysToAmber: null,
        daysToRed: null,
        state: 'few',
      },
    };
    await open(page);

    await expect(card(page).locator('.few')).toContainText('Poucos dados');
    await expect(card(page).locator('svg.spark')).toHaveCount(0);
    await expect(card(page)).not.toContainText('Chega a 50%');
  });

  test('dispensa os avisos exibidos e mostra um aviso que chegou depois', async ({
    page,
  }, info) => {
    system.capacity = {
      ...defaultCapacity(),
      alerts: [
        { id: 'a1', metric: 'hours', percent: 81, detectedAt: '2026-10-31T09:00:00Z' },
        { id: 'a2', metric: 'database', percent: 85, detectedAt: '2026-10-31T09:00:00Z' },
      ],
    };
    await open(page);

    const alert = card(page).locator('.alert');
    await expect(alert).toContainText('Capacidade em Risco');
    await expect(alert).toContainText('Horas do Mês, Dados');
    await check(page, info, 'capacity-alert', 'light');

    system.capacity.alerts.push({
      id: 'a3',
      metric: 'memory',
      percent: 90,
      detectedAt: '2026-10-31T09:10:00Z',
    });
    await alert.getByRole('button', { name: 'Dispensar' }).click();
    await expect(alert.locator('.alert-text span')).toHaveText('Memória');
    expect(system.capacityDismissals).toBe(1);
  });

  test('mantém o aviso quando o descarte falha e permite dispensá-lo ao tentar novamente', async ({
    page,
  }) => {
    system.capacity = {
      ...defaultCapacity(),
      alerts: [{ id: 'a1', metric: 'hours', percent: 81, detectedAt: '2026-10-31T09:00:00Z' }],
    };
    await page.route(
      '**/api/v1/identity/capacity/alerts/seen',
      (route) => route.fulfill({ status: 503 }),
      { times: 1 },
    );
    await open(page);

    const alert = card(page).locator('.alert');
    const error = card(page).getByRole('alert');
    const dismiss = alert.getByRole('button', { name: 'Dispensar' });
    await expect(alert).toBeVisible();
    await dismiss.click();

    await expect(error).toHaveText(
      'O serviço de avisos está temporariamente indisponível. Tente novamente em instantes.',
    );
    await expect(error).toBeVisible();
    await expect(alert).toBeVisible();
    expect(system.capacityDismissals).toBe(0);

    await dismiss.click();

    await expect(alert).toHaveCount(0);
    await expect(error).toHaveCount(0);
    expect(system.capacityDismissals).toBe(1);
  });

  test('mostra o erro quando a leitura falha, sem esconder o resto da tela', async ({ page }) => {
    system.capacity = null;
    await open(page);

    await expect(card(page).getByRole('alert')).toContainText(
      'Não foi possível carregar a capacidade.',
    );
    await expect(page.getByRole('heading', { level: 2, name: 'Saúde' })).toBeVisible();
  });

  test('mostra os dados ao atualizar após uma falha na leitura', async ({ page }) => {
    system.capacity = null;
    await open(page);

    const error = card(page).getByRole('alert');
    await expect(error).toHaveText('Não foi possível carregar a capacidade.');
    await expect(meters(page)).toHaveCount(0);

    system.capacity = defaultCapacity();
    await card(page).getByRole('button', { name: 'Atualizar', exact: true }).click();

    await expect(error).toHaveCount(0);
    await expect(meters(page)).toHaveCount(3);
    await expect(meters(page).nth(0)).toContainText('14,7 MB de 1 GB');
    await expect(meters(page).nth(1)).toContainText('180 MB de 512 MB');
    await expect(meters(page).nth(2)).toContainText('684 h de 750 h');
  });
});
