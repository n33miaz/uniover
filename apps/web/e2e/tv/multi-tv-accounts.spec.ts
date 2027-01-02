import { Page } from '@playwright/test';
import { GUEST } from '../auth/identity-mock';
import { expect, test } from '../fixtures';
import { MockTv, openStreams, sseUrls } from './tv-mock';
import {
  CASA,
  RAPHAEL,
  identity,
  tv,
  useMultiTvSetup,
  serve,
  openTv,
  expectSound,
  switcherButton,
  switchDialog,
  chip,
  header,
} from './multi-tv-setup';

useMultiTvSetup();

test.describe('uma TV só', () => {
  test('com uma TV só, comandos e fluxo levam o id dela', async ({ page }) => {
    serve([CASA]);
    await openTv(page, 'TV');
    await expect(page.getByRole('button', { name: 'TV, personalizar' })).toBeVisible();
    await expect(header(page).locator('.chevron')).toHaveCount(0);
    await expect
      .poll(async () => (await sseUrls(page)).at(-1))
      .toBe(`/api/v1/tv/events?tvId=${CASA.id}`);
    expect(await openStreams(page)).toBe(1);
    await expect(chip(page, 'Spotify')).toBeVisible();
    await page.getByRole('button', { name: 'OK', exact: true }).click();
    await expect
      .poll(() => tv.requests.filter((r) => r.path === '/keys').map((r) => r.tvId))
      .toEqual([CASA.id]);
    await expect(page.getByRole('button', { name: 'Teclado', exact: true })).toBeVisible();
  });

  test('com o servidor sem a lista de TVs (404) o app age como sempre', async ({ page }) => {
    tv.tvs = null;
    await openTv(page, 'TV');
    expect(await sseUrls(page)).toEqual(['/api/v1/tv/events']);
    expect(tv.requests.some((r) => r.path === '/tvs')).toBe(true);
    expect(tv.requests.filter((r) => r.path !== '/layout' && r.tvId !== null)).toEqual([]);
  });
});

test.describe('conta que só vê a TV dela', () => {
  test('com uma TV só visível não há seletor, e só a TV dela vai nos pedidos', async ({ page }) => {
    identity.guests.push({
      id: '00000000-0000-4000-8000-000000000071',
      displayName: GUEST.displayName,
      email: GUEST.email,
      password: GUEST.password,
      createdAt: '2026-10-19T15:00:00Z',
      disabledAt: null,
      permissions: ['module:tv', 'tv:control', 'tv:launch'],
    });
    identity.role = 'guest';
    serve([CASA, RAPHAEL]);
    tv.members[RAPHAEL.id] = ['00000000-0000-4000-8000-000000000071'];

    await openTv(page, 'TV');
    await expect(header(page).locator('.chevron')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'TV, personalizar' })).toBeVisible();
    await expect
      .poll(async () => (await sseUrls(page)).at(-1))
      .toBe(`/api/v1/tv/events?tvId=${RAPHAEL.id}`);
    expect(await openStreams(page)).toBe(1);
    // É a TV do Raphael (volume 7, Netflix, sem teclado), não a padrão.
    await expect(page.locator('[aria-label="Volume 7"]').first()).toBeVisible();
    await expect(chip(page, 'Netflix')).toBeVisible();
    await expect(chip(page, 'Spotify')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Teclado', exact: true })).toHaveCount(0);
    expect(tv.requests.filter((r) => r.tvId !== null && r.tvId !== RAPHAEL.id)).toEqual([]);
    expect(tv.denied).toEqual([]);
    await expectSound(page);
  });

  test('uma conta que está em duas TVs escolhe entre as duas, e nunca vê as que não são dela', async ({
    page,
  }) => {
    const OTHER: MockTv = {
      ...RAPHAEL,
      id: '33333333-3333-4333-8333-333333333333',
      name: 'Garagem',
      agentSlug: 'pc-garagem',
    };
    identity.guests.push({
      id: '00000000-0000-4000-8000-000000000072',
      displayName: GUEST.displayName,
      email: GUEST.email,
      password: GUEST.password,
      createdAt: '2026-10-19T15:00:00Z',
      disabledAt: null,
      permissions: ['module:tv', 'tv:control'],
    });
    identity.role = 'guest';
    serve([CASA, RAPHAEL, OTHER]);
    tv.members[RAPHAEL.id] = ['00000000-0000-4000-8000-000000000072'];
    tv.members[OTHER.id] = ['00000000-0000-4000-8000-000000000072'];

    await openTv(page, 'Garagem');
    await switcherButton(page).click();
    const dialog = switchDialog(page);
    await expect(dialog.locator('button.ui-row')).toHaveCount(2);
    await expect(dialog.getByRole('button', { name: /Casa/ })).toHaveCount(0);
  });

  test('sair e entrar noutra conta sem recarregar a página não leva a lista nem o tvId da anterior', async ({
    page,
  }) => {
    const GUEST_ID = '00000000-0000-4000-8000-000000000073';
    identity.guests.push({
      id: GUEST_ID,
      displayName: GUEST.displayName,
      email: GUEST.email,
      password: GUEST.password,
      createdAt: '2026-10-19T15:00:00Z',
      disabledAt: null,
      permissions: ['module:tv', 'tv:control'],
    });
    serve([CASA, RAPHAEL]);
    tv.members[RAPHAEL.id] = [GUEST_ID];

    // O dono vê as duas TVs e abre a padrão, com o seletor.
    await openTv(page, 'Casa');
    await expect(switcherButton(page)).toBeVisible();
    // A página não será recarregada daqui até o fim: este marcador some se ela for.
    await page.evaluate(() => ((window as unknown as { __samePage: boolean }).__samePage = true));
    const streamsBefore = (await sseUrls(page)).length;

    // Sai pelo roteador (sem `goto`) e entra como a convidada, que só vê a TV do Raphael.
    await inApp(page, '/ajustes/perfil');
    await page.getByRole('button', { name: 'Sair' }).click();
    await expect(page).toHaveURL(/\/entrar/);
    const requestsBefore = tv.requests.length;
    await page.getByLabel('E-mail').fill(GUEST.email);
    await page.getByLabel('Senha', { exact: true }).fill(GUEST.password);
    await page.getByRole('button', { name: 'Entrar', exact: true }).click();
    await expect(page).not.toHaveURL(/\/entrar/);
    await inApp(page, '/tv');

    // É a TV do Raphael (volume 7, Netflix), sem seletor: nada da lista do dono ficou.
    await expect(page.locator('[aria-label="Volume 7"]').first()).toBeVisible();
    await expect(chip(page, 'Netflix')).toBeVisible();
    await expect(header(page).locator('.chevron')).toHaveCount(0);
    expect(
      await page.evaluate(() => (window as unknown as { __samePage?: boolean }).__samePage),
    ).toBe(true);
    // Comandos e fluxo só levam o id da TV que ela vê.
    expect(
      tv.requests.slice(requestsBefore).filter((r) => r.tvId !== null && r.tvId !== RAPHAEL.id),
    ).toEqual([]);
    expect(
      (await sseUrls(page))
        .slice(streamsBefore)
        .filter((url) => url.includes('tvId') && !url.endsWith(`tvId=${RAPHAEL.id}`)),
    ).toEqual([]);
    expect(tv.denied).toEqual([]);
  });
});

/** Vai a outra tela pelo roteador, sem recarregar a página (o `goto` do Playwright a recarrega e apaga a memória do app). */
async function inApp(page: Page, path: string) {
  await page.evaluate((target) => {
    history.pushState(null, '', target);
    window.dispatchEvent(new PopStateEvent('popstate', { state: null }));
  }, path);
}
