import { GUEST } from '../auth/identity-mock';
import { expect, test } from '../fixtures';
import { sseUrls } from './tv-mock';
import {
  CASA,
  RAPHAEL,
  identity,
  tv,
  useMultiTvSetup,
  serve,
  openTv,
  chip,
  pickTv,
  menuDialogOpen,
  menuDialog,
} from './multi-tv-setup';

useMultiTvSetup();

test.describe('duas TVs', () => {
  test('trocar de TV não mostra os atalhos da anterior na nova, nem por um instante', async ({
    page,
  }) => {
    serve([CASA, RAPHAEL]);
    await openTv(page, 'Casa');
    await expect(chip(page, 'Spotify')).toBeVisible();

    // A TV nova ainda não respondeu: o que se sabia da anterior já saiu da tela.
    let release!: () => void;
    tv.shortcutsGate = new Promise<void>((resolve) => (release = resolve));
    await pickTv(page, 'Raphael');
    await expect(page.getByRole('heading', { level: 1, name: 'Raphael' })).toBeVisible();
    await expect(chip(page, 'Spotify')).toHaveCount(0);
    await expect(chip(page, 'Netflix')).toHaveCount(0);

    release();
    tv.shortcutsGate = null;
    await expect(chip(page, 'Netflix')).toBeVisible();
    await expect(chip(page, 'Spotify')).toHaveCount(0);
    await expect(page.locator('[aria-label="Volume 7"]').first()).toBeVisible();

    // Os pedidos e o fluxo passam a ser os da TV nova.
    await expect.poll(() => sseUrls(page)).toContain(`/api/v1/tv/events?tvId=${RAPHAEL.id}`);
    expect(
      tv.requests.filter((r) => r.path === '/shortcuts' && r.tvId === RAPHAEL.id).length,
    ).toBeGreaterThan(0);

    // Voltar à primeira mostra só a dela.
    await pickTv(page, 'Casa');
    await expect(chip(page, 'Spotify')).toBeVisible();
    await expect(chip(page, 'Netflix')).toHaveCount(0);
  });

  test('a TV escolhida fica guardada para a próxima vez, e a preferência é de cada TV', async ({
    page,
  }) => {
    // O que se testa é o que fica guardado: no WebKit a entrada da tela e das folhas, animada, toma boa parte do prazo.
    await page.emulateMedia({ reducedMotion: 'reduce' });
    serve([CASA, RAPHAEL]);
    await openTv(page, 'Casa');
    await pickTv(page, 'Raphael');
    await expect(page.getByRole('heading', { level: 1, name: 'Raphael' })).toBeVisible();

    // A escolha visual de uma TV não vale para a outra (as preferências são por conta e por TV).
    await menuDialogOpen(page);
    await menuDialog(page).getByRole('button', { name: 'Personalizar', exact: true }).click();
    const sheet = page.locator('app-tv-customize-sheet dialog');
    await sheet.getByRole('button', { name: 'Grande', exact: true }).click();
    await sheet.getByRole('button', { name: 'Concluir' }).click();
    await expect(sheet).toBeHidden();
    await expect.poll(() => tv.layouts[RAPHAEL.id]?.['buttonSize']).toBe('large');

    await page.reload();
    await expect(page.getByRole('heading', { level: 1, name: 'Raphael' })).toBeVisible();
    await expect.poll(() => sseUrls(page)).toContain(`/api/v1/tv/events?tvId=${RAPHAEL.id}`);
    await menuDialogOpen(page);
    await menuDialog(page).getByRole('button', { name: 'Personalizar', exact: true }).click();
    await expect(sheet.getByRole('button', { name: 'Grande', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await sheet.getByRole('button', { name: 'Concluir' }).click();

    // A outra TV segue com as escolhas dela (aqui, o padrão).
    await pickTv(page, 'Casa');
    await expect(page.getByRole('heading', { level: 1, name: 'Casa' })).toBeVisible();
    await menuDialogOpen(page);
    await menuDialog(page).getByRole('button', { name: 'Personalizar', exact: true }).click();
    await expect(sheet.getByRole('button', { name: 'Confortável', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await sheet.getByRole('button', { name: 'Concluir' }).click();
  });

  test('convidada ajusta uma TV e volta à base sem alterar a outra', async ({ page }) => {
    const guestId = '00000000-0000-4000-8000-000000000074';
    identity.guests.push({
      id: guestId,
      displayName: GUEST.displayName,
      email: GUEST.email,
      password: GUEST.password,
      createdAt: '2026-10-19T15:00:00Z',
      disabledAt: null,
      permissions: ['module:tv', 'tv:control'],
    });
    identity.role = 'guest';
    serve([CASA, RAPHAEL]);
    tv.members[CASA.id] = [guestId];
    tv.members[RAPHAEL.id] = [guestId];
    const layout = (name: string) => ({
      name,
      buttonSize: 'comfortable',
      showMedia: true,
      showChannel: true,
      startPage: 'last',
      padSpeed: 'normal',
      pillLayout: 'sides',
      extraKeys: null,
      dismissedSuggestions: [],
    });
    tv.layouts[CASA.id] = layout('Sala');
    tv.layouts[RAPHAEL.id] = layout('Raphael');

    await openTv(page, 'Sala');
    await menuDialogOpen(page);
    await menuDialog(page).getByRole('button', { name: 'Personalizar', exact: true }).click();
    const sheet = page.getByRole('dialog', { name: 'Personalizar' });
    await sheet.getByRole('button', { name: 'Compacto', exact: true }).click();
    await expect(sheet.getByRole('button', { name: 'Compacto', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    // A convidada ajusta só para ela: a base comum do dono não recebe nada.
    expect(tv.layouts[CASA.id]?.['buttonSize']).toBe('comfortable');
    await sheet.getByRole('button', { name: 'Voltar ao Padrão da TV' }).click();
    await expect(sheet.getByRole('button', { name: 'Confortável', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await sheet.getByRole('button', { name: 'Concluir' }).click();
    await pickTv(page, 'Raphael');
    await expect(page.getByRole('heading', { level: 1, name: 'Raphael' })).toBeVisible();
    expect(
      tv.requests.filter((request) => request.path === '/layout' && request.method === 'PUT'),
    ).toEqual([]);
  });

  test('se a TV guardada sumiu, cai na padrão sem erro', async ({ page }) => {
    serve([CASA, RAPHAEL]);
    await openTv(page, 'Casa');
    await pickTv(page, 'Raphael');
    await expect(page.getByRole('heading', { level: 1, name: 'Raphael' })).toBeVisible();

    // O administrador removeu a TV do Raphael: a lista nova só tem a padrão.
    tv.tvs = tv.tvs!.filter((item) => item.id !== RAPHAEL.id);
    await page.reload();
    await expect(page.getByRole('heading', { level: 1, name: 'TV' })).toBeVisible();
    await expect(chip(page, 'Spotify')).toBeVisible();
    await expect(page.getByRole('alert')).toHaveCount(0);
  });
});
