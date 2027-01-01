import { BrowserContext, Page } from '@playwright/test';
import { IdentityMock, OWNER_ID, mockIdentityApi } from '../auth/identity-mock';
import { weekUse } from '../family/use-mock';
import { expect, expectNoHorizontalScroll, test } from '../fixtures';
import { expectNoA11yViolations, settle, smallTargets } from '../screens/screen-helpers';
import { installFakeEventSource, mockTvApi } from '../tv/tv-mock';
import { PeopleMock, everyDay, mockPeopleApi } from './people-mock';

// A API é simulada pelas rotas do Playwright, que não enxergam o que passa pelo service worker.
test.use({ serviceWorkers: 'block' });

const BIA = '00000000-0000-4000-8000-000000000051';
const ANA = '00000000-0000-4000-8000-000000000052';

let identity: IdentityMock;
let people: PeopleMock;

const guest = (id: string, displayName: string, permissions?: string[]) => ({
  id,
  displayName,
  email: `${displayName.toLowerCase()}@exemplo.com`,
  password: 'frase-longa-de-teste',
  createdAt: '2026-10-19T15:00:00Z',
  disabledAt: null,
  permissions,
});

test.beforeEach(async ({ context, page }) => {
  identity = await mockIdentityApi(context);
  identity.loggedIn = true;
  identity.guests.push(guest(BIA, 'Bia', ['module:tv', 'tv:control', 'module:pc']));
  await mockTvApi(context, identity);
  people = await mockPeopleApi(context, identity);
  await installFakeEventSource(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
});

/** Entra como convidada; `manages`: administra pessoas. */
function asGuest(manages: boolean, permissions = ['module:tv', 'tv:control', 'module:training']) {
  identity.guests.push(guest(ANA, 'Ana', permissions));
  identity.role = 'guest';
  people.manages = manages;
}

const tvCard = (page: Page) => page.getByRole('region', { name: 'TV', exact: true });
const openBia = async (page: Page) => {
  await page.goto(`/ajustes/pessoas?pessoa=${BIA}`);
  await expect(page.getByRole('heading', { name: 'Bia' })).toBeVisible();
};

test('o dono vai da lista à pessoa, limita a TV num toque e dá mais tempo', async ({ page }) => {
  await page.goto('/ajustes/pessoas');
  await page.getByRole('link', { name: 'Tempo e uso de Bia' }).click();
  await expect(tvCard(page)).toContainText('Sem limite');
  await tvCard(page).getByRole('button', { name: '2 h por dia' }).click();
  await expect(tvCard(page).getByText('Limite salvo.')).toBeVisible();
  await expect(tvCard(page).locator('.in-force')).toHaveText('2 h por dia');
  await tvCard(page).getByRole('button', { name: 'Mais 30 min hoje' }).click();
  await expect(tvCard(page)).toContainText('Restam 1 h 45 min, já com 30 min a mais.');
  expect(people.writes.map(({ path }) => path)).toEqual(['limits', 'extra-minutes']);

  await page.getByRole('link', { name: 'Todas as Pessoas' }).click();
  await expect(page).toHaveURL(/\/ajustes\/pessoas$/);
  await expect(page.getByRole('link', { name: 'Tempo e uso de Bia' })).toBeVisible();
});

test('o dono ajusta os horários; no PC, sem minutos contados, só há horários', async ({ page }) => {
  await openBia(page);
  const pc = page.getByRole('region', { name: 'PC', exact: true });
  await expect(pc).toContainText('ainda não são contados');
  await expect(pc.getByRole('button', { name: '1 h por dia' })).toHaveCount(0);
  await pc.getByText('Ajustar Dias e Horários').click();
  await expect(pc.getByRole('spinbutton')).toHaveCount(0);
  await pc.getByRole('button', { name: 'Adicionar Horário' }).click();
  await pc.getByLabel('Até as').fill('20:30');
  await pc.getByRole('button', { name: 'Salvar' }).click();
  await expect(pc.locator('.in-force')).toHaveText('Das 8h às 20h30');
});

test('tornar administradora pede a passkey e põe a marca', async ({ page }) => {
  await openBia(page);
  const manager = page.getByRole('switch', { name: 'Pode administrar pessoas' });
  await manager.click();
  await expect(page.getByRole('dialog')).toContainText('administra as pessoas');
  await page.getByRole('dialog').getByRole('button', { name: 'Cancelar' }).click();
  await expect(manager).not.toBeChecked();
  expect(people.managers.size).toBe(0);

  identity.stepUpValid = true;
  await manager.click();
  await expect(page.getByText('Bia agora administra pessoas.')).toBeVisible();
  await page.goto('/ajustes/pessoas');
  await expect(page.locator('.person', { hasText: 'Bia' }).locator('.manager')).toHaveText('Admin');
});

test('quem administra pessoas entra só nas telas delas e só com o que a API aceita', async ({
  page,
}) => {
  asGuest(true);
  await page.goto('/ajustes');
  await expect(page.getByRole('link', { name: /^Pessoas e Permissões/ })).toBeVisible();
  await expect(
    page.getByRole('link', { name: /^(TVs por Pessoa|Sistema|Atividades)/ }),
  ).toHaveCount(0);
  await page.getByRole('link', { name: /^Pessoas e Permissões/ }).click();
  const row = page.locator('.person', { hasText: 'Bia' });
  await expect(row.getByRole('button', { name: 'Permissões de Bia' })).toBeVisible();
  await expect(row.getByRole('button', { name: 'Acessos' })).toHaveCount(0);
  await expect(page.locator('.person', { hasText: 'Ana' })).toHaveCount(0);
  await row.getByRole('link', { name: 'Tempo e uso de Bia' }).click();
  await expect(tvCard(page)).toBeVisible();
  await expect(page.getByRole('switch', { name: 'Pode administrar pessoas' })).toHaveCount(0);
  await page.goto('/ajustes/sistema');
  await expect(page).toHaveURL(/\/$/);
});

test('uma convidada comum não chega às pessoas', async ({ page }) => {
  asGuest(false);
  await page.goto('/ajustes/pessoas');
  await expect(page).toHaveURL(/\/$/);
});

test('a pessoa vê o próprio tempo e quem administra a conta', async ({ page }) => {
  asGuest(false);
  people.limits = { 'module:tv': everyDay(60) };
  await page.goto('/ajustes/perfil');
  const mine = page.getByRole('region', { name: 'Seu Tempo de Uso' });
  await mine.getByText('Limites, Uso e Quem Administra').click();
  await expect(mine).toContainText('1 h por dia');
  await expect(mine).toContainText('Restam 15 min hoje');
  await expect(mine).toContainText('Quem administra a sua conta');
});

const LONG_NAME = 'Maria Aparecida dos Santos Albuquerque C';

/** `/me/usage` de quem está em duas famílias, por cima do mock de pessoas. */
async function inFamilies(context: BrowserContext, families: string[]) {
  await context.route('**/api/v1/identity/me/usage', (route) => {
    const use = weekUse(new Date());
    const own = { open: true, reason: null, opensAt: null, closesAt: null, warning: false };
    const counts = { last7Days: 0, last30Days: 0 };
    return route.fulfill({
      json: {
        ...use,
        modules: use.modules.map((module) => ({
          ...module,
          ...own,
          minutesLeftToday: null,
          extraMinutesToday: 0,
          limits: [],
          timesClosed: counts,
          extraMinutes: counts,
        })),
        measured: ['time.module:tv'],
        managedBy: [{ id: OWNER_ID, displayName: 'Dono', role: 'owner' }],
        families: families.map((holderName, at) => ({
          id: `00000000-0000-4000-8000-00000000019${at}`,
          name: `Família de ${holderName}`.slice(0, 40),
          holderId: OWNER_ID,
          holderName,
          usage: weekUse(new Date(), at === 0),
        })),
      },
    });
  });
}

const openMine = async (page: Page) => {
  await page.goto('/ajustes/perfil');
  await page.getByText('Limites, Uso e Quem Administra').click();
  await expect(page.getByText('Quem administra a sua conta')).toBeVisible();
};

test('the member sees who sees what, with the same numbers', async ({ context, page }) => {
  asGuest(false);
  await inFamilies(context, ['Irmão', 'Avó']);
  await openMine(page);
  const first = page.getByRole('region', { name: 'Família de Irmão' });
  await expect(first.locator('.shown')).toHaveText(/Hoje\s*1 h 45 min/);
  await expect(first).toContainText('Irmão vê este tempo');
  const second = page.getByRole('region', { name: 'Família de Avó' });
  await expect(second.locator('.shown')).toHaveText(/Hoje\s*1 h 15 min/);
  await expect(second.getByRole('listitem')).toHaveCount(1);
  // Each family has its own day.
  await first.getByRole('radio', { name: /: 2 h 55 min$/ }).click();
  await expect(first.locator('.total')).toHaveText('2 h 55 min');
  await expect(second.locator('.shown')).toContainText('Hoje');
});

test('with no family, Perfil is as before', async ({ page }) => {
  asGuest(false);
  await openMine(page);
  await expect(page.locator('app-usage-view')).toBeVisible();
  await expect(page.locator('app-my-family-usage')).toHaveCount(0);
});

for (const width of [360, 412, 1280]) {
  test(`Perfil with families is sound at ${width} px, light and dark`, async ({
    context,
    page,
  }) => {
    asGuest(false);
    await inFamilies(context, [LONG_NAME, 'Avó']);
    await page.setViewportSize({ width, height: 800 });
    await openMine(page);
    await expect(page.locator('app-usage-week')).toHaveCount(2);
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme });
      await settle(page);
      await expectNoHorizontalScroll(page);
      expect(await smallTargets(page)).toEqual([]);
      expect(await cut(page)).toEqual([]);
      await expectNoA11yViolations(page);
      const shots = process.env['FAMILY_SHOTS'];
      if (shots) {
        await page.screenshot({
          path: `${shots}/perfil-${width}-${colorScheme}.png`,
          fullPage: true,
        });
      }
    }
  });
}

test('perto do fim a TV avisa; no fim, diz quando volta e devolve o controle com mais tempo', async ({
  page,
}) => {
  asGuest(false);
  people.limits = { 'module:tv': everyDay(60) };
  people.tvClosesAt = new Date(Date.now() + 4 * 60_000).toISOString();
  await page.goto('/tv');
  await expect(page.getByText(/O tempo da TV acaba às \d\d:\d\d\./)).toBeVisible();

  people.tvClosed = {
    reason: 'minutes',
    opensAt: new Date(Date.now() + 86_400_000).toISOString(),
  };
  await page.reload();
  await expect(
    page.getByRole('heading', { level: 1, name: 'O tempo da TV acabou por hoje' }),
  ).toBeVisible();
  await expect(page.getByText(/Abre de novo amanhã às/)).toBeVisible();
  await expect(page.getByRole('link', { name: 'Treino' })).toBeVisible();
  await expect(page).toHaveURL(/\/tv\/?$/);
  await settle(page);
  await expectNoA11yViolations(page);

  people.tvClosed = null;
  people.tvClosesAt = null;
  await page.getByRole('button', { name: 'Conferir de Novo' }).click();
  await expect(page.getByRole('heading', { name: 'O tempo da TV acabou por hoje' })).toHaveCount(0);
  await expect(page.locator('app-tv-page')).toBeVisible();
});

test('sem conexão e com erro, a página da pessoa diz qual é e tenta de novo', async ({ page }) => {
  people.failTime = 0;
  await page.goto(`/ajustes/pessoas?pessoa=${BIA}`);
  await expect(page.getByRole('alert')).toContainText('Sem conexão');
  people.failTime = 500;
  await page.getByRole('button', { name: 'Tentar de Novo' }).click();
  await expect(page.getByRole('alert')).toContainText('Não foi possível');
  people.failTime = null;
  await page.getByRole('button', { name: 'Tentar de Novo' }).click();
  await expect(tvCard(page)).toBeVisible();
});

for (const scheme of ['light', 'dark'] as const) {
  test(`nada é cortado em 360 px com a letra a 200 %, no tema ${scheme}`, async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 740 });
    await page.emulateMedia({ colorScheme: scheme });
    people.limits = { 'module:tv': everyDay(120, [{ from: '08:00', to: '22:00' }]) };
    await openBia(page);
    await page.getByRole('button', { name: '7 Dias' }).click();
    for (const summary of await page.locator('app-person-time-card summary').all()) {
      await summary.click();
    }
    await settle(page);
    await expectNoHorizontalScroll(page);
    expect(await smallTargets(page)).toEqual([]);
    await expectNoA11yViolations(page);

    const larger = () => page.evaluate(() => (document.documentElement.style.fontSize = '200%'));
    await larger();
    await expectNoHorizontalScroll(page);
    expect(await cut(page)).toEqual([]);

    asGuest(false);
    await page.goto('/ajustes/perfil');
    await page.getByText('Limites, Uso e Quem Administra').click();
    await expect(page.getByRole('region', { name: 'Seu Tempo de Uso' })).toContainText('Restam');
    await larger();
    await expectNoHorizontalScroll(page);
    expect(await cut(page)).toEqual([]);
  });
}

/** Textos das telas novas que passam da caixa ou da largura da janela. */
function cut(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    Array.from(
      document.querySelectorAll<HTMLElement>(
        'app-person-page :is(button, a, p, h2, h3, strong, span, input, label), app-my-usage-section :is(button, p, h2, strong, span)',
      ),
    )
      .filter((el) => {
        const box = el.getBoundingClientRect();
        if (box.width === 0 || el.closest('.ui-visually-hidden')) return false;
        const clipped =
          getComputedStyle(el).overflowX !== 'visible' && el.scrollWidth > el.clientWidth + 1;
        return clipped || box.right > innerWidth + 1 || box.left < -1;
      })
      .map((el) => `${el.tagName} ${el.className} "${el.textContent?.trim().slice(0, 40)}"`),
  );
}
