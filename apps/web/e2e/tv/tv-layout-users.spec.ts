import { Page } from '@playwright/test';
import { ALL_PERMISSIONS, GUEST, OWNER_ID, mockIdentityApi } from '../auth/identity-mock';
import { expect, test } from '../fixtures';
import { MockTv, TvMock, emitSse, installFakeEventSource, mockTvApi, sseUrls } from './tv-mock';

const TV: MockTv = {
  id: '11111111-1111-4111-8111-111111111111',
  name: 'TV',
  isDefault: true,
  agentSlug: 'test-pc',
  kind: 'android',
  online: true,
  capabilities: [
    'tv.remote',
    'tv.kind.android',
    'tv.adb',
    'tv.settings.open.v1',
    'tv.power.off.v1',
    'tv.key.GUIDE',
    'tv.key.INFO',
  ],
};
const PERSONAL = `uniover.tv.prefs.v2.${OWNER_ID}`;
const CACHE = `uniover.tv.layout.v1.${TV.id}`;
const PENDING = `uniover.tv.layout.pending.${TV.id}`;
const EARLY_PREFS = {
  name: '',
  buttonSize: 'comfortable',
  showMedia: true,
  showChannel: true,
  vibration: true,
  startPage: 'last',
  padSpeed: 'normal',
};

interface Profile {
  name: string;
  local?: Record<string, string>;
  server?: Record<string, unknown>;
  lastPage?: string;
  secondaryTv?: boolean;
}

const profiles: Profile[] = [
  { name: 'fresh profile' },
  {
    name: 'unscoped v1',
    local: {
      'uniover.tv.prefs.v1': JSON.stringify({
        showMedia: false,
        showChannel: false,
        pillLayout: 'row',
      }),
    },
  },
  {
    name: 'early account-scoped v2 with an old stage',
    local: { [PERSONAL]: JSON.stringify(EARLY_PREFS) },
    lastPage: 'touchpad',
  },
  {
    name: 'account-scoped v2 with a fixed numeric start',
    local: {
      [PERSONAL]: JSON.stringify({
        ...EARLY_PREFS,
        startPage: 'numbers',
        pillLayout: 'sides',
        extraKeys: null,
        dismissedSuggestions: [],
      }),
    },
  },
  {
    name: 'per-TV v2 from an older profile',
    secondaryTv: true,
    local: {
      [PERSONAL]: JSON.stringify({ showMedia: false, showChannel: false }),
      [`${PERSONAL}.tv.${TV.id}`]: JSON.stringify(EARLY_PREFS),
    },
  },
  { name: 'corrupt v2', local: { [PERSONAL]: '{"showMedia":' } },
  { name: 'partial shared layout', server: { startPage: 'touchpad' } },
  {
    name: 'partial cached layout and old last-TV marker',
    local: {
      [CACHE]: JSON.stringify({ startPage: 'touchpad' }),
      [`uniover.tv.layout.last.${OWNER_ID}`]: JSON.stringify({ id: TV.id, isDefault: true }),
    },
    server: { startPage: 'touchpad' },
  },
  {
    name: 'partial pending layout',
    local: { [PENDING]: JSON.stringify({ startPage: 'numbers' }) },
  },
];

test.use({ serviceWorkers: 'block', reducedMotion: 'reduce' });

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });

async function openRemote(page: Page, tv: TvMock, profile: Profile): Promise<void> {
  if (profile.server) tv.layouts[TV.id] = profile.server;
  if (profile.local || profile.lastPage) {
    await page.addInitScript(
      ({ local, lastPage }) => {
        const marker = 'test.tv-layout.seeded';
        if (sessionStorage.getItem(marker)) return;
        sessionStorage.setItem(marker, 'true');
        for (const [key, value] of Object.entries(local ?? {})) localStorage.setItem(key, value);
        if (lastPage) sessionStorage.setItem('uniover.tv.stage-page', lastPage);
      },
      { local: profile.local, lastPage: profile.lastPage },
    );
  }
  await page.goto('/tv');
  await expect.poll(() => sseUrls(page)).toContain('/api/v1/tv/events');
  await emitSse(page, 'tv.state', tv.state);
  await emitSse(page, 'tv.shortcuts', tv.shortcuts);
  await expect
    .poll(() => tv.requests.some(({ method, path }) => method === 'GET' && path === '/layout'))
    .toBe(true);
  await expect(page.locator('.pager [data-page]')).toHaveCount(1);
  await expect(page.locator('.pager [data-page]')).toHaveAttribute('data-page', 'directions');
}

for (const profile of profiles) {
  test(`default buttons and commands for ${profile.name}`, async ({ context, page }) => {
    const identity = await mockIdentityApi(context);
    identity.loggedIn = true;
    const tv = await mockTvApi(context, identity);
    tv.tvs = [{ ...TV, isDefault: !profile.secondaryTv }];
    await installFakeEventSource(page);
    await openRemote(page, tv, profile);

    await expect(page.locator('.tv')).toHaveAttribute('data-pills', 'sides');
    const commands = [
      ['Aumentar o volume', 'VOLUME_UP'],
      ['Diminuir o volume', 'VOLUME_DOWN'],
      ['Próximo canal', 'CHANNEL_UP'],
      ['Canal anterior', 'CHANNEL_DOWN'],
      ['Voltar', 'BACK'],
      ['Início da TV', 'HOME'],
      ['Mudo', 'MUTE'],
      ['Pausar', 'PLAY_PAUSE'],
      ['Anterior', 'MEDIA_PREVIOUS'],
      ['Próxima', 'MEDIA_NEXT'],
      ['OK', 'OK'],
    ];
    for (const [name, key] of commands) {
      const before = tv.keysSent().length;
      await button(page, name).click();
      await expect.poll(() => tv.keysSent().slice(before)).toEqual([key]);
    }
    const directions = [
      { name: 'Para cima', key: 'UP', x: 0.5, y: 0.14 },
      { name: 'Para baixo', key: 'DOWN', x: 0.5, y: 0.86 },
      { name: 'Para a esquerda', key: 'LEFT', x: 0.14, y: 0.5 },
      { name: 'Para a direita', key: 'RIGHT', x: 0.86, y: 0.5 },
    ];
    for (const { name, key, x, y } of directions) {
      const target = button(page, name);
      const box = (await target.boundingBox())!;
      const before = tv.keysSent().length;
      await target.click({ position: { x: box.width * x, y: box.height * y } });
      await expect.poll(() => tv.keysSent().slice(before)).toEqual([key]);
    }

    await button(page, 'Configurações da TV').click();
    await expect.poll(() => tv.settingsScreens()).toEqual(['SETTINGS']);
    await button(page, 'Atalho 1').click();
    await expect
      .poll(() => tv.requests.filter((request) => request.path.endsWith('/launch')))
      .toHaveLength(1);
    await button(page, 'Teclado').click();
    const keyboard = page.getByRole('dialog', { name: 'Teclado' });
    await keyboard.getByRole('textbox').fill('UniOver');
    await expect
      .poll(() => tv.requests.find(({ path }) => path === '/text')?.body?.['text'])
      .toBe('UniOver');
    await keyboard.getByRole('button', { name: 'Fechar', exact: true }).click();

    await button(page, 'Mais opções').click();
    await button(page, 'Mais botões').click();
    await button(page, 'Guia').click();
    await expect.poll(() => tv.keysSent().at(-1)).toBe('GUIDE');
    await page.keyboard.press('Escape');

    await button(page, 'Desligar a TV').click();
    await button(page, 'Agendar desligamento').click();
    await button(page, '15 min').click();
    await page.getByRole('button', { name: /^Agendar para / }).click();
    await expect.poll(() => tv.powerSchedule.active?.['status']).toBe('pending');
    await expect(button(page, 'Modo dormir')).toBeVisible();
    await button(page, 'Desligar').click();
    await expect.poll(() => tv.powerOffModes()).toHaveLength(1);
  });
}

test('older explicit choices stay editable and both optional pages work after opt-in', async ({
  context,
  page,
}) => {
  const identity = await mockIdentityApi(context);
  identity.loggedIn = true;
  const tv = await mockTvApi(context, identity);
  tv.tvs = [{ ...TV }];
  await installFakeEventSource(page);
  await openRemote(page, tv, {
    name: 'customized v2',
    local: {
      [PERSONAL]: JSON.stringify({
        ...EARLY_PREFS,
        buttonSize: 'large',
        showMedia: false,
        showChannel: false,
        pillLayout: 'row',
        extraKeys: ['GUIDE', 'INPUT'],
      }),
    },
  });

  await expect(page.locator('.tv')).toHaveAttribute('data-pills', 'row');
  await expect(button(page, 'Próximo canal')).toHaveCount(0);
  await expect(button(page, 'Pausar')).toHaveCount(0);
  const extras = page.locator(
    '.bottom button:is([aria-label="Guia"], [aria-label="Entradas"], [aria-label="Informações"])',
  );
  await expect
    .poll(() =>
      extras.evaluateAll((buttons) => buttons.map((item) => item.getAttribute('aria-label'))),
    )
    .toEqual(['Guia', 'Entradas', 'Informações']);
  await expect(button(page, 'Teclado')).toBeVisible();
  await page.getByRole('button', { name: /, personalizar/i }).click();
  const customize = page.getByRole('dialog', { name: 'Personalizar' });
  await customize.getByText('Restaurar padrão', { exact: true }).click();
  const numbers = customize.getByRole('switch', { name: 'Teclado numérico', exact: true });
  const touchpad = customize.getByRole('switch', { name: 'Touchpad', exact: true });
  await expect(numbers).not.toBeChecked();
  await expect(touchpad).not.toBeChecked();
  await numbers.check();
  await touchpad.check();
  await page.keyboard.press('Escape');

  await expect(page.locator('.tv')).toHaveAttribute('data-pills', 'sides');
  await expect(button(page, 'Próximo canal')).toBeVisible();
  await expect(button(page, 'Pausar')).toBeVisible();
  const pager = page.locator('.pager');
  await pager.press('ArrowRight');
  await expect(pager.locator('[data-page="numbers"]')).not.toHaveAttribute('inert', '');
  for (const digit of '0123456789') {
    const before = tv.keysSent().length;
    await button(page, `Número ${digit}`).click();
    await expect.poll(() => tv.keysSent().slice(before)).toEqual([`NUM_${digit}`]);
  }
  await pager.press('End');
  const pad = pager.locator('[data-page="touchpad"] .pad');
  await expect(pad).toBeInViewport();
  const before = tv.keysSent().length;
  await pad.click();
  await expect.poll(() => tv.keysSent().slice(before)).toEqual(['OK']);
  await page.reload();
  await expect(page.locator('.pager')).toHaveAttribute('data-pages', '3');
});

test('a guest with older preferences can return to the TV defaults after a stale cache is cleared', async ({
  context,
  page,
}) => {
  const guestId = '00000000-0000-4000-8000-000000000061';
  const identity = await mockIdentityApi(context);
  identity.guests.push({
    id: guestId,
    ...GUEST,
    createdAt: '2026-10-19T15:00:00Z',
    disabledAt: null,
    permissions: [...ALL_PERMISSIONS],
  });
  identity.role = 'guest';
  identity.loggedIn = true;
  const tv = await mockTvApi(context, identity);
  tv.tvs = [{ ...TV }];
  await installFakeEventSource(page);
  await openRemote(page, tv, {
    name: 'old guest',
    local: {
      [CACHE]: JSON.stringify({ showMedia: false, showChannel: false }),
      [`uniover.tv.prefs.v2.${guestId}`]: JSON.stringify({ showChannel: false, pillLayout: 'row' }),
    },
  });

  await expect(button(page, 'Pausar')).toBeVisible();
  await expect(button(page, 'Próximo canal')).toHaveCount(0);
  await page.getByRole('button', { name: /, personalizar/i }).click();
  await button(page, 'Voltar ao padrão da TV').click();
  await page.keyboard.press('Escape');
  await expect(page.locator('.tv')).toHaveAttribute('data-pills', 'sides');
  await button(page, 'Próximo canal').click();
  await expect.poll(() => tv.keysSent()).toEqual(['CHANNEL_UP']);
  expect(tv.requests.filter(({ method, path }) => path === '/layout' && method !== 'GET')).toEqual(
    [],
  );
});
