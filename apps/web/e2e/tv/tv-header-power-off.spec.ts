import { Page } from '@playwright/test';
import { IdentityMock, OWNER, mockIdentityApi } from '../auth/identity-mock';
import { expect, expectNoHorizontalScroll, screenshot, test } from '../fixtures';
import { expectNoA11yViolations, settle, smallTargets } from '../screens/screen-helpers';
import { TvMock, emitSse, installFakeEventSource, mockTvApi, waitForTvStream } from './tv-mock';

// A API é simulada pelas rotas do Playwright, que não enxergam o que passa pelo service worker.
test.use({ serviceWorkers: 'block' });

let identity: IdentityMock;
let tv: TvMock;

test.beforeEach(async ({ context, page }) => {
  identity = await mockIdentityApi(context);
  tv = await mockTvApi(context, identity);
  await installFakeEventSource(page);
});

async function signIn(page: Page) {
  await page.goto('/entrar');
  await page.getByLabel('E-mail').fill(OWNER.email);
  await page.getByLabel('Senha', { exact: true }).fill(OWNER.password);
  await page.getByRole('button', { name: 'Entrar', exact: true }).click();
  await expect(page).toHaveURL(/\/$/);
}

/** Entra e abre /tv. */
async function openTv(page: Page) {
  await signIn(page);
  await page.goto('/tv');
  await waitForTvStream(page, tv);
  await emitSse(page, 'tv.state', tv.state);
  await emitSse(page, 'tv.shortcuts', tv.shortcuts);
  await expect(page.getByRole('button', { name: 'OK', exact: true })).toBeVisible();
  await settle(page);
}

const header = (page: Page) => page.locator('.tv > header.head');
const powerButton = (page: Page) => header(page).getByRole('button', { name: 'Desligar a TV' });
const powerDialog = (page: Page) =>
  page.getByRole('dialog', { name: 'Desligar a TV', exact: true });

test.describe('folha de desligar', () => {
  test('é uma janela no centro com Desligar em destaque; sem agendamento seguro não há a opção de agendar', async ({
    page,
  }) => {
    await openTv(page);
    await powerButton(page).click();
    const sheet = powerDialog(page);
    await expect(sheet).toBeVisible();

    // Opções do mesmo formato, cada uma com título; sem título da janela, sem textos de apoio e sem Cancelar.
    await expect(sheet.getByRole('button')).toHaveText(['Desligar', /^Modo Dormir/]);
    await expect(sheet.locator('.opt.danger')).toHaveCount(1);
    await expect(sheet.getByRole('heading')).toHaveCount(0);
    await expect(sheet.getByRole('button', { name: /Agendar/ })).toHaveCount(0);
    await expect(sheet.getByRole('button', { name: 'Cancelar', exact: true })).toHaveCount(0);

    // No centro da tela, nas duas direções.
    await expect
      .poll(async () => {
        const box = (await sheet.boundingBox())!;
        const view = page.viewportSize()!;
        return [
          Math.round(Math.abs(box.x + box.width / 2 - view.width / 2)),
          Math.round(Math.abs(box.y + box.height / 2 - view.height / 2)),
        ];
      })
      .toEqual([0, 0]);
    expect(tv.count('/power/off')).toBe(0);
  });

  /** Uma TV com agendamento seguro, para a folha oferecer os tempos prontos. */
  const schedulableTv = () => {
    tv.tvs = [
      {
        id: '11111111-1111-4111-8111-111111111111',
        name: 'TV',
        isDefault: true,
        agentSlug: 'pc-casa',
        kind: 'android',
        online: true,
        capabilities: ['tv.remote', 'tv.kind.android', 'tv.power.off.v1'],
      },
    ];
  };

  test('confirma a hora local, altera e cancela o agendamento', async ({ page }) => {
    // Relógio fixo no meio da tarde (hora do aparelho): o teste não pode depender de a execução cair perto da meia-noite,
    // quando "daqui a 30 min" já é amanhã e o texto ganha a data (ver o teste de virada de dia abaixo).
    await page.clock.setFixedTime(new Date(2026, 10, 7, 15, 10, 0));
    schedulableTv();
    await openTv(page);
    await powerButton(page).click();
    const sheet = powerDialog(page);
    await expect(sheet).toBeVisible();
    await sheet.getByRole('button', { name: 'Agendar Desligamento' }).click();
    // Os tempos prontos são chips, na ordem do pedido; "Escolher horário" abre o horário do dia.
    await expect(sheet.locator('.chip')).toHaveText([
      '15 min',
      '30 min',
      '1 h',
      '2 h',
      'Escolher horário',
    ]);
    await expect(powerButton(page).locator('.scheduled')).toHaveCount(0);
    await sheet.getByRole('button', { name: '30 min' }).click();
    await expect(sheet.getByRole('button', { name: '30 min' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await sheet.getByRole('button', { name: /^Agendar para \d{2}:\d{2}$/ }).click();
    // Mesmo dia: só a hora, sem data.
    await expect(sheet.locator('.schedule-active')).toContainText(/Desliga às \d{2}:\d{2}/);
    await expect(sheet.locator('.schedule-active')).not.toContainText(/\d{2}\/\d{2}/);
    await expect(sheet.locator('.schedule-active .left')).toHaveText('em 30 min');
    // O botão de energia ganha o relógio miúdo; a hora e o tempo que falta ficam só dentro da folha.
    await expect(powerButton(page).locator('.scheduled')).toHaveCount(1);
    await sheet.getByRole('button', { name: '1 h' }).click();
    await sheet.getByRole('button', { name: /^Agendar para \d{2}:\d{2}$/ }).click();
    await expect
      .poll(
        () =>
          tv.requests.filter(
            (request) => request.method === 'PUT' && request.path === '/power/schedule',
          ).length,
      )
      .toBe(2);
    await sheet.getByRole('button', { name: 'Cancelar agendamento' }).click();
    await expect(sheet).not.toContainText('Desliga às');
    await expect(powerButton(page).locator('.scheduled')).toHaveCount(0);
    expect(tv.count('/power/off')).toBe(0);
    expect(await smallTargets(page)).toEqual([]);
    await expectNoHorizontalScroll(page);
    await expectNoA11yViolations(page);
  });

  test('virando o dia, o agendamento mostra a data e o tempo que falta em elementos separados', async ({
    page,
  }) => {
    // 23:50 + 30 min = 00:20 de amanhã: a hora vem com a data (dd/mm/aaaa), e "em 30 min" é outro elemento, afastado pelo
    // espaçamento do flex (no texto corrido não há espaço entre os dois, por isso a checagem é por elemento).
    await page.clock.setFixedTime(new Date(2026, 10, 7, 23, 50, 0));
    schedulableTv();
    await openTv(page);
    await powerButton(page).click();
    const sheet = powerDialog(page);
    await expect(sheet).toBeVisible();
    await sheet.getByRole('button', { name: 'Agendar Desligamento' }).click();
    await sheet.getByRole('button', { name: '30 min' }).click();
    await sheet.getByRole('button', { name: /^Agendar para / }).click();
    const active = sheet.locator('.schedule-active');
    await expect(active.locator('> span').first()).toHaveText(/^Desliga às 08\/11\/2026, 00:20$/);
    await expect(active.locator('.left')).toHaveText('em 30 min');
    await sheet.getByRole('button', { name: 'Cancelar agendamento' }).click();
    await expect(sheet).not.toContainText('Desliga às');
    expect(tv.count('/power/off')).toBe(0);
  });

  test('o botão Desligar fica visível sem rolar, mesmo com o agendamento aberto', async ({
    page,
  }, info) => {
    tv.tvs = [
      {
        id: '11111111-1111-4111-8111-111111111111',
        name: 'TV',
        isDefault: true,
        agentSlug: 'pc-casa',
        kind: 'android',
        online: true,
        capabilities: ['tv.remote', 'tv.kind.android', 'tv.power.off.v1'],
      },
    ];
    await openTv(page);
    await powerButton(page).click();
    const sheet = powerDialog(page);
    await expect(sheet).toBeVisible();
    await sheet.getByRole('button', { name: 'Agendar Desligamento' }).click();
    // O estado mais alto da janela: atalho escolhido, com a confirmação do horário na tela.
    await sheet.getByRole('button', { name: '30 min' }).click();
    await expect(sheet.getByRole('button', { name: /^Agendar para/ })).toBeAttached();
    const off = sheet.getByRole('button', { name: 'Desligar', exact: true });
    await expect
      .poll(async () => {
        const box = await off.boundingBox();
        const height = page.viewportSize()!.height;
        return box !== null && box.y >= 0 && box.y + box.height <= height + 0.5;
      })
      .toBe(true);
    await screenshot(page, `test-results/config-2/power-schedule-${info.project.name}.png`);
  });
});
