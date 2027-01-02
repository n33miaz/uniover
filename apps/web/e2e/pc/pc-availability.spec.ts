import { type Page } from '@playwright/test';
import { GUEST, IdentityMock, mockIdentityApi } from '../auth/identity-mock';
import { expect, expectNoHorizontalScroll, test } from '../fixtures';
import { expectNoA11yViolations } from '../screens/screen-helpers';
import { installFakeEventSource, mockTvApi } from '../tv/tv-mock';
import { padCenter } from './pc-fingers';
import { PcMock, mockPcApi } from './pc-mock';
import { openPc, status } from './pc-open';
import { openModule } from '../home/open-module';

// A API é simulada pelas rotas do Playwright, que não enxergam o que passa pelo service worker.
test.use({ serviceWorkers: 'block' });

let identity: IdentityMock;
let pc: PcMock;

test.beforeEach(async ({ context, page }) => {
  identity = await mockIdentityApi(context);
  identity.loggedIn = true;
  pc = await mockPcApi(context, identity);
  // A Início consulta o estado da casa e abre o fluxo de eventos da TV: sem ela as telas dependeriam da API real.
  await mockTvApi(context, identity);
  await installFakeEventSource(page);
});

/** Um toque curto e parado do mouse (os eventos de ponteiro são os mesmos do dedo). */
async function tap(page: Page, x: number, y: number) {
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.up();
}

test.describe('Início', () => {
  test('o cartão do PC segue "Em Breve" sem PC ligado e abre o módulo quando há um', async ({
    page,
  }) => {
    pc.status = { available: false, online: false, apps: [] };
    await page.goto('/');
    const card = page.locator('article[data-module="pc"]');
    await expect(card).toContainText('Em Breve');
    await expect(card.locator('a')).toHaveCount(0);

    pc.status = { available: true, online: true, apps: [] };
    await page.goto('/');
    await expect(card).not.toContainText('Em Breve');
    await openModule(page, 'pc');
    await expect(page).toHaveURL(/\/pc\/$/);
    await expect(status(page)).toHaveText('Conectado');
  });

  test('quem não tem a permissão não consulta o estado do PC e fica com o cartão planejado', async ({
    page,
  }) => {
    identity.role = 'guest';
    identity.guests.push({
      id: '00000000-0000-4000-8000-000000000051',
      displayName: GUEST.displayName,
      email: GUEST.email,
      password: GUEST.password,
      createdAt: '2026-10-19T15:00:00Z',
      disabledAt: null,
      permissions: ['module:training'],
    });
    await page.goto('/');
    await expect(page.locator('article[data-module="pc"]')).toContainText('Em Breve');
    expect(pc.requests.filter((r) => r.path === '/status')).toHaveLength(0);
  });
});

test.describe('Estados', () => {
  test('PC desconectado: avisa, não mostra controle morto e tenta de novo', async ({ page }) => {
    pc.status = { available: true, online: false, apps: [] };
    await page.goto('/pc');
    await expect(page.getByRole('heading', { name: 'PC Desconectado' })).toBeVisible();
    await expect(page.locator('.pad')).toHaveCount(0);

    pc.status = { ...pc.status, online: true };
    await page.getByRole('button', { name: 'Tentar de Novo' }).click();
    await expect(status(page)).toHaveText('Conectado');
    await expect(page.locator('.pad')).toBeVisible();
  });

  test('sem PC seu com o controle ligado: diz como instalar e ligar', async ({ page }) => {
    pc.status = { available: false, online: false, apps: [] };
    await page.goto('/pc');
    await expect(page.getByRole('heading', { name: 'Nenhum PC Seu Conectado' })).toBeVisible();
    await expect(
      page.getByText('Conecte o PC com um link e um QR: o controle já vem ligado.'),
    ).toBeVisible();
    await expect(page.getByRole('link', { name: 'Conectar o PC' })).toHaveAttribute(
      'href',
      '/conectar',
    );
    await expectNoHorizontalScroll(page);
    await expectNoA11yViolations(page);
  });

  test('o PC que cai no meio do uso muda a tela', async ({ page }) => {
    await openPc(page, '/pc/midia');
    pc.status = { ...pc.status, online: false };
    pc.commandFailure = { status: 503, kind: 'agent-offline' };
    await page.getByRole('button', { name: 'Mudo' }).click();
    await expect(page.getByRole('heading', { name: 'PC Desconectado' })).toBeVisible();
  });

  test('conta sem a permissão volta à Início e nunca chama a API do PC', async ({ page }) => {
    identity.role = 'guest';
    identity.guests.push({
      id: '00000000-0000-4000-8000-000000000051',
      displayName: GUEST.displayName,
      email: GUEST.email,
      password: GUEST.password,
      createdAt: '2026-10-19T15:00:00Z',
      disabledAt: null,
      permissions: ['module:training'],
    });
    await page.goto('/pc/tela');
    await expect(page).not.toHaveURL(/\/pc/);
    await expect(page.getByRole('button', { name: 'Como usar a tela do PC' })).toHaveCount(0);
    expect(pc.requests).toEqual([]);
  });

  test('convidada com a permissão do PC usa o módulo', async ({ page }) => {
    identity.role = 'guest';
    identity.guests.push({
      id: '00000000-0000-4000-8000-000000000051',
      displayName: GUEST.displayName,
      email: GUEST.email,
      password: GUEST.password,
      createdAt: '2026-10-19T15:00:00Z',
      disabledAt: null,
      permissions: ['module:pc'],
    });
    await openPc(page);
    const { x, y } = await padCenter(page);
    await tap(page, x, y);
    await expect.poll(() => pc.sent('/click')).toEqual([{ button: 'LEFT' }]);
    expect(pc.denied).toEqual([]);
  });
});
