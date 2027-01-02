import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import { GUEST, IdentityMock, OWNER, mockIdentityApi } from '../auth/identity-mock';
import { expect, expectNoHorizontalScroll, screenshot, test } from '../fixtures';
import { settle } from '../screens/screen-helpers';
import { DevicesMock, mockDevicesApi } from './devices-mock';

const WINDOWS_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';
const SCAN = '/ajustes/dispositivos?codigo=bcdf2345';
const WIDTHS = [320, 360, 412, 1280];
const SWITCH = 'Não é você? Troque de conta';
// Cada passada de `expectFits` são 8 telas (assentar, axe e print): de 1 a 6 s cada uma, conforme a carga da máquina.
const PASS_BUDGET = 30_000;

// A API é simulada pelas rotas do Playwright, que não enxergam o que passa pelo service worker.
test.use({ serviceWorkers: 'block' });

let identity: IdentityMock;
let devices: DevicesMock;

test.beforeEach(async ({ context }) => {
  identity = await mockIdentityApi(context);
  devices = await mockDevicesApi(context, identity);
  identity.loggedIn = true;
});

function seedGuest() {
  identity.guests.push({
    id: '00000000-0000-4000-8000-000000000051',
    displayName: GUEST.displayName,
    email: GUEST.email,
    password: GUEST.password,
    createdAt: '2026-10-19T15:00:00Z',
    disabledAt: null,
    permissions: ['module:tv', 'tv:control', 'module:pc'],
  });
}

/** A mesma tela em cada largura, clara e escura: sem rolagem lateral e sem falha séria de contraste. */
async function expectFits(page: Page, path: (name: string) => string, name: string) {
  test.setTimeout(test.info().timeout + PASS_BUDGET);
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 800 });
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme });
      await settle(page);
      await expectNoHorizontalScroll(page);
      const { violations } = await new AxeBuilder({ page }).analyze();
      const serious = violations.filter((v) => ['serious', 'critical'].includes(v.impact ?? ''));
      expect(
        serious.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(' ')}`),
        `${name} ${width} ${colorScheme}`,
      ).toEqual([]);
      await screenshot(page, path(`${name}-${width}-${colorScheme}.png`));
    }
  }
}

async function signInAsGuest(page: Page) {
  await expect(page).toHaveURL(/\/entrar\?next=/);
  expect(page.url()).not.toMatch(/bcdf/i);
  await page.getByLabel('E-mail').fill(GUEST.email);
  await page.getByLabel('Senha', { exact: true }).fill(GUEST.password);
  await page.getByRole('button', { name: 'Entrar', exact: true }).click();
}

test('a folha do código diz de quem o computador será e volta com ele depois de trocar de conta', async ({
  page,
}, info) => {
  seedGuest();
  devices.openCodes.add('BCDF2345');
  await page.goto(SCAN);
  const owner = page.getByRole('dialog', { name: 'Conectar Computador' });
  await expect(owner.getByText(`Este computador será de ${OWNER.displayName}`)).toBeVisible();
  await expect(owner.getByText(OWNER.email)).toBeVisible();
  // O primeiro foco continua no código: um Enter nunca sai da conta.
  await expect(owner.getByLabel('Código do computador')).toBeFocused();
  await expectFits(page, (name) => info.outputPath(name), 'owner-sheet');

  await owner.getByRole('button', { name: SWITCH }).click();
  await signInAsGuest(page);
  const guest = page.getByRole('dialog', { name: 'Aprovar Este Computador' });
  await expect(guest.getByText(`Este computador será de ${GUEST.displayName}`)).toBeVisible();
  await expect(guest.getByLabel('Código do computador')).toHaveValue('BCDF-2345');
  await expect(guest.getByLabel('Código do computador')).toBeFocused();
  await expectFits(page, (name) => info.outputPath(name), 'guest-sheet');
  await guest.getByLabel('Sua senha').fill(GUEST.password);
  await guest.getByRole('button', { name: 'Aprovar' }).click();
  await expect(page.getByText(`Este computador agora é de ${GUEST.displayName}`)).toBeVisible();
  await expect(page.getByText('Só esta conta e quem você incluir em Compartilhar')).toBeVisible();
  await expectFits(page, (name) => info.outputPath(name), 'guest-after');
});

test('o QR que conecta sozinho diz de quem o computador é, com o Desfazer na mesma tela', async ({
  page,
}, info) => {
  devices.connect.nearby = true;
  devices.connect.codes.set('BCDF2345', 'PC da Sala');
  await page.goto(SCAN);
  const scan = page.locator('app-scan-connect');
  await expect(scan.getByText('PC da Sala conectado')).toBeVisible();
  await expect(scan.getByText(`Este computador agora é de ${OWNER.displayName}`)).toBeVisible();
  await expect(scan.getByRole('button', { name: 'Desfazer' })).toBeVisible();
  await expectFits(page, (name) => info.outputPath(name), 'scan');
  await scan.getByRole('button', { name: 'Desfazer' }).click();
  await expect(scan.getByText('PC da Sala foi desconectado.')).toBeVisible();
  await expect(scan.getByRole('button', { name: SWITCH })).toBeVisible();
});

test('o QR que não vale mais diz por quê e leva a digitar o código de agora', async ({
  page,
}, info) => {
  devices.connect.nearby = true;
  await page.goto(SCAN);
  const scan = page.locator('app-scan-connect');
  await expect(scan.getByText('venceu, já foi usado ou foi recusado')).toBeVisible();
  await expect(scan.getByRole('button')).toHaveCount(1);
  await expectFits(page, (name) => info.outputPath(name), 'scan-dead');
  await scan.getByRole('button', { name: 'Digitar o Código' }).click();
  const sheet = page.getByRole('dialog', { name: 'Conectar Computador' });
  await expect(sheet.getByLabel('Código do computador')).toHaveValue('');
  await sheet.getByLabel('Código do computador').fill('GHJK6789');
  await sheet.getByRole('button', { name: 'Recusar Código' }).click();
  await expect(sheet.getByText('Código inválido, vencido, já usado ou recusado.')).toBeVisible();
  await expect(sheet.locator('.ui-btn.primary')).toHaveText(['Digitar Outro Código']);
  await expectFits(page, (name) => info.outputPath(name), 'sheet-dead');
});

test.describe('no computador com Windows', () => {
  test.use({ userAgent: WINDOWS_UA, isMobile: false, hasTouch: false });

  test('a página diz de quem o computador será antes do download e no passo de aprovar', async ({
    page,
  }, info) => {
    seedGuest();
    await page.goto('/conectar');
    await expect(page.getByText(`Este computador será de ${OWNER.displayName}`)).toBeVisible();
    await expect(page.getByText('Se o Windows Avisar')).toBeVisible();
    await expectFits(page, (name) => info.outputPath(name), 'connect-start');

    await page.getByRole('button', { name: 'Já Tenho o Arquivo' }).click();
    await page.getByRole('button', { name: 'Já Abri' }).click();
    await page.getByRole('button', { name: 'Ele Pediu o QR' }).click();
    await expect(page.getByText('Pelo celular, vale a conta que está aberta nele.')).toBeVisible();
    await expectFits(page, (name) => info.outputPath(name), 'connect-approve');

    await page.getByRole('button', { name: SWITCH }).click();
    await signInAsGuest(page);
    await expect(page.getByRole('heading', { name: 'Aprove Este Computador' })).toBeVisible();
    await expect(page.getByText(`Este computador será de ${GUEST.displayName}`)).toBeVisible();

    await expect
      .poll(() => [...devices.connect.sessions.values()].filter((pc) => !pc).length)
      .toBeGreaterThan(0);
    const mine = [...devices.connect.sessions.keys()].at(-1)!;
    devices.connect.link(mine, { id: 'pc-1', name: 'PC da Sala' });
    await expect(page.getByRole('heading', { name: 'PC da Sala Está Conectado' })).toBeVisible();
    await expect(page.getByText(`Este computador agora é de ${GUEST.displayName}`)).toBeVisible();
    await expectFits(page, (name) => info.outputPath(name), 'connect-done');
  });

  test('a folha de conectar este PC diz de quem ele será e explica o aviso do Windows', async ({
    page,
  }, info) => {
    await page.goto('/ajustes/dispositivos');
    await page.getByRole('button', { name: 'Conectar Este PC' }).click();
    const sheet = page.getByRole('dialog', { name: 'Conectar Este PC' });
    await expect(sheet.getByText(`Este computador será de ${OWNER.displayName}`)).toBeVisible();
    await expect(sheet.getByRole('button', { name: 'Fechar' })).toBeFocused();
    await sheet.getByText('Se o Windows Avisar').click();
    await expect(sheet.getByText('clique em Executar assim mesmo.')).toBeVisible();
    await expectFits(page, (name) => info.outputPath(name), 'connect-sheet');
  });
});
