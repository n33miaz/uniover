import { join } from 'node:path';
import { Page } from '@playwright/test';
import { IdentityMock, mockIdentityApi } from '../auth/identity-mock';
import { expect, expectNoHorizontalScroll, screenshot, test } from '../fixtures';
import { expectNoA11yViolations, settle, smallTargets } from '../screens/screen-helpers';
import {
  MockShortcut,
  MockTv,
  TvMock,
  installFakeEventSource,
  mockTvApi,
  sseUrls,
} from './tv-mock';

const ANDROID_CAPS = ['tv.remote', 'tv.kind.android', 'tv.adb'];
// O que o agente de uma Samsung declara: o tipo, a mensagem de teclas e uma capacidade por tecla opcional.
const SAMSUNG_KEYS = [
  'INPUT',
  'INFO',
  'GUIDE',
  'TOOLS',
  'CHANNEL_LIST',
  'EXIT',
  'PLAY',
  'PAUSE',
  'STOP',
  'REWIND',
  'FAST_FORWARD',
  'RED',
  'GREEN',
  'YELLOW',
  'BLUE',
  'SUBTITLE',
  'ASPECT',
  'SLEEP',
  'E_MANUAL',
];
const SAMSUNG_CAPS = [
  'tv.remote',
  'tv.kind.samsung',
  'tv.key.v3',
  ...SAMSUNG_KEYS.map((key) => `tv.key.${key}`),
];

export const CASA: MockTv = {
  id: '11111111-1111-4111-8111-111111111111',
  name: 'Casa',
  isDefault: true,
  agentSlug: 'pc-casa',
  kind: 'android',
  online: true,
  capabilities: ANDROID_CAPS,
  state: {
    power: 'on',
    volume: 22,
    app: null,
    connection: 'hot',
    agentOnline: true,
    updatedAt: '2026-10-19T14:02:00Z',
  },
  shortcuts: [shortcut(1, 'Spotify')],
};
export const RAPHAEL: MockTv = {
  id: '22222222-2222-4222-8222-222222222222',
  name: 'Raphael',
  isDefault: false,
  agentSlug: 'pc-raphael',
  kind: 'samsung',
  online: true,
  capabilities: SAMSUNG_CAPS,
  state: {
    power: 'on',
    volume: 7,
    app: null,
    connection: 'hot',
    agentOnline: true,
    updatedAt: '2026-10-19T14:02:00Z',
  },
  shortcuts: [shortcut(1, 'Netflix')],
};

/** A Samsung como a única TV da conta (então a padrão): abre direto, sem passar pelo seletor. */
export const ALONE: MockTv = { ...RAPHAEL, isDefault: true };
/** Com a Casa ao lado (uma TV sozinha não mostra o nome no cabeçalho). */
export const withHome = (raphael: MockTv): MockTv[] => [raphael, { ...CASA, isDefault: false }];

function shortcut(position: number, label: string): MockShortcut {
  return {
    id: `00000000-0000-4000-8000-0000000002${String(position).padStart(2, '0')}${label.length}`,
    position,
    package: `exemplo.${label.toLowerCase()}`,
    tvLabel: label,
    customLabel: null,
    enabled: true,
    installed: true,
  };
}

export let identity: IdentityMock;
export let tv: TvMock;

/** Chamada no topo de cada arquivo: os hooks valem só para o arquivo que os registra. */
export function useMultiTvSetup() {
  // A API é simulada pelas rotas do Playwright, que não enxergam o que passa pelo service worker.
  test.use({ serviceWorkers: 'block' });

  test.beforeEach(async ({ context, page }) => {
    identity = await mockIdentityApi(context);
    tv = await mockTvApi(context, identity);
    await installFakeEventSource(page);
    identity.loggedIn = true;
  });
}

/** Onde vão os prints (quem roda o teste aponta uma pasta); sem a variável, ficam em `test-results`. */
export const SHOTS = process.env['TV_MULTI_SHOTS'] ?? 'test-results';

/** O dono de volta à TV com as TVs do servidor dadas (uma cópia: cada teste muda as suas). */
export function serve(list: readonly MockTv[]) {
  tv.tvs = list.map((item) => ({ ...item }));
}

export async function openTv(page: Page, title: string) {
  await page.goto('/tv');
  await expect.poll(() => sseUrls(page).then((urls) => urls.length)).toBeGreaterThan(0);
  await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
  await settle(page);
}

async function useScheme(page: Page, scheme: 'light' | 'dark') {
  await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
  await expect(page.locator('html')).toHaveAttribute('data-theme', scheme);
  await settle(page);
}

export async function shoot(page: Page, name: string, project: string) {
  for (const scheme of ['light', 'dark'] as const) {
    await useScheme(page, scheme);
    await screenshot(page, join(SHOTS, `${name}-${scheme}-${project}.png`));
  }
}

export async function expectSound(page: Page) {
  await expectNoHorizontalScroll(page);
  expect(await smallTargets(page)).toEqual([]);
  for (const scheme of ['light', 'dark'] as const) {
    await useScheme(page, scheme);
    await expectNoA11yViolations(page);
  }
}

export const header = (page: Page) => page.locator('.tv > header.head');
export const switcherButton = (page: Page) => header(page).locator('h1 button');
export const switchDialog = (page: Page) => page.getByRole('dialog', { name: 'Escolher a TV' });
export const chip = (page: Page, label: string) => page.locator(`.shortcut[aria-label="${label}"]`);
export const menuDialog = (page: Page) => page.getByRole('dialog', { name: 'Mais opções' });

export async function pickTv(page: Page, name: string) {
  await switcherButton(page).click();
  await expect(switchDialog(page)).toBeVisible();
  await switchDialog(page)
    .getByRole('button', { name: new RegExp(name) })
    .click();
  await expect(switchDialog(page)).toBeHidden();
}

export async function menuDialogOpen(page: Page) {
  await header(page).getByRole('button', { name: 'Mais opções' }).click();
  await expect(menuDialog(page)).toBeVisible();
}
