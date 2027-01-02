import AxeBuilder from '@axe-core/playwright';
import { Page } from '@playwright/test';
import { GUEST, IdentityMock, OWNER, mockIdentityApi } from '../auth/identity-mock';
import { passkeyPassword } from '../auth/passkey-form';
import { expect, expectNoHorizontalScroll, screenshot, test } from '../fixtures';
import { settle } from '../screens/screen-helpers';
import {
  DEFAULT_LOG,
  DevicesMock,
  NEWER_SHA,
  PREVIOUS_SHA,
  RATE_LIMITED_CODE,
  mockDevicesApi,
  storedAgent,
  storedUpdate,
} from './devices-mock';

// A API é simulada pelas rotas do Playwright, que não enxergam o que passa pelo service worker.
test.use({ serviceWorkers: 'block' });

let identity: IdentityMock;
let devices: DevicesMock;

test.beforeEach(async ({ context }) => {
  identity = await mockIdentityApi(context);
  devices = await mockDevicesApi(context, identity);
});

async function addVirtualAuthenticator(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
}

async function signIn(page: Page) {
  await page.goto('/entrar');
  await page.getByLabel('E-mail').fill(OWNER.email);
  await page.getByLabel('Senha', { exact: true }).fill(OWNER.password);
  await page.getByRole('button', { name: 'Entrar', exact: true }).click();
  await expect(page).toHaveURL(/\/$/);
}

/** Entra, (no Chromium) cadastra uma passkey no autenticador virtual e abre Configurações > Dispositivos. */
async function openDevices(page: Page, browserName: string, expandMaintenance = true) {
  if (browserName === 'chromium') await addVirtualAuthenticator(page);
  await signIn(page);
  if (browserName === 'chromium') {
    await page.goto('/ajustes/seguranca');
    await page.getByRole('button', { name: 'Cadastrar Passkey' }).click();
    await passkeyPassword(page).fill(OWNER.password);
    await page.getByLabel('Nome da passkey (opcional)').fill('Notebook');
    await page.getByRole('button', { name: 'Cadastrar', exact: true }).click();
    await expect(page.getByText('Passkey cadastrada.', { exact: true })).toBeVisible();
  }
  await page.goto('/ajustes');
  await page.getByRole('link', { name: /^Dispositivos/ }).click();
  await expect(page).toHaveURL(/\/ajustes\/dispositivos$/);
  await expect(page.getByRole('heading', { level: 2, name: 'Computadores' })).toBeVisible();
  if (!expandMaintenance) return;
  // A manutenção de cada computador vem dobrada; abre as dobras para alcançar as ações.
  await page.locator('.item, .empty').first().waitFor();
  await expect(async () => {
    await page.locator('details.maintenance').evaluateAll((all) => {
      for (const details of all as HTMLDetailsElement[]) details.open = true;
    });
    await expect(page.locator('details.maintenance:not([open])')).toHaveCount(0, { timeout: 500 });
  }).toPass();
}

async function typeCode(page: Page, code: string) {
  await page.getByLabel('Código do computador').fill(code);
}

function seriousViolations(violations: { id: string; impact?: string | null }[]) {
  return violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => v.id);
}

test.describe('dispositivos', () => {
  test('mostra o vazio explicativo e cabe na tela', async ({ page, browserName }, info) => {
    await openDevices(page, browserName);
    await expect(page.getByText('Nenhum computador conectado.')).toBeVisible();
    await expectNoHorizontalScroll(page);
    // A tela chega com a entrada escalonada: o print só vale depois dela.
    await settle(page);
    await screenshot(page, `test-results/devices-empty-${info.project.name}.png`);
    const { violations } = await new AxeBuilder({ page }).analyze();
    expect(seriousViolations(violations)).toEqual([]);
  });

  test('pareia com a passkey: o código vale em minúsculas e sem hífen; o pedido é repetido uma vez', async ({
    page,
    browserName,
  }, info) => {
    devices.openCodes.add('BCDF2345');
    await openDevices(page, browserName);
    // No WebKit não há autenticador virtual: só o passo da passkey é pulado (a confirmação já vale).
    if (browserName !== 'chromium') identity.stepUpValid = true;

    await page.getByRole('button', { name: 'Conectar Computador' }).click();
    const sheet = page.getByRole('dialog', { name: 'Conectar Computador' });
    await expect(sheet).toBeVisible();
    await expect(sheet.getByRole('button', { name: /fechar|close/i })).toHaveCount(0);
    const code = sheet.getByLabel('Código do computador');
    await expect(code).toHaveAttribute('autocomplete', 'one-time-code');
    await expect(sheet.getByLabel('Nome do computador')).toHaveValue('PC de casa');
    await expect(sheet.getByRole('button', { name: 'Aprovar' })).toBeDisabled();

    await code.fill('bcdf2345');
    await expect(code).toHaveValue('BCDF-2345');
    await expectNoHorizontalScroll(page);
    await settle(page);
    await screenshot(page, `test-results/devices-sheet-${info.project.name}.png`);
    const { violations } = await new AxeBuilder({ page }).analyze();
    expect(seriousViolations(violations)).toEqual([]);

    await sheet.getByRole('button', { name: 'Aprovar' }).click();

    if (browserName === 'chromium') {
      const dialog = page.getByRole('dialog', { name: 'Confirmar com passkey' });
      await expect(dialog).toBeVisible();
      await expect(dialog).toContainText('conectar um computador');
      await dialog.getByRole('button', { name: 'Confirmar' }).click();
    }

    await expect(page.getByText('Computador PC de casa conectado.')).toBeVisible();
    await expect(sheet).toHaveCount(0);
    await expect(page.locator('.item .name')).toHaveText(['PC de casa']);
    await expect(page.locator('.item .connection')).toBeVisible();

    const approvals = devices.requests.filter((r) => r.path === '/pairing/approve');
    expect(approvals.map((r) => r.body)).toEqual(
      Array(browserName === 'chromium' ? 2 : 1).fill({
        userCode: 'BCDF2345',
        name: 'PC de casa',
        tvName: null,
        tvMemberIds: [],
      }),
    );
    if (browserName === 'chromium') {
      expect(identity.requests.some((r) => r.path === '/step-up/complete')).toBe(true);
    }
    expect(devices.openCodes.size).toBe(0);
    await expectNoHorizontalScroll(page);
  });

  test('pergunta como chamar a TV, curto, e manda o apelido junto do pareamento', async ({
    page,
    browserName,
  }, info) => {
    devices.openCodes.add('BCDF2345');
    await openDevices(page, browserName);
    if (browserName !== 'chromium') identity.stepUpValid = true;

    await page.getByRole('button', { name: 'Conectar Computador' }).click();
    const sheet = page.getByRole('dialog', { name: 'Conectar Computador' });
    const nickname = sheet.getByLabel('Como Chamar Esta TV?');
    await expect(nickname).toHaveValue('');
    await expect(nickname).toHaveAttribute('placeholder', 'TV');
    await expect(nickname).toHaveAttribute('maxlength', '20');

    await sheet.getByLabel('Código do computador').fill('bcdf2345');
    await nickname.fill('#sala');
    await expect(sheet.getByRole('button', { name: 'Aprovar' })).toBeDisabled();
    await nickname.fill('Sala');
    await expect(sheet.getByRole('button', { name: 'Aprovar' })).toBeEnabled();
    await expectNoHorizontalScroll(page);
    await settle(page);
    await screenshot(
      page,
      `${process.env['TV_ADMIN_SHOTS'] ?? 'test-results'}/tv-admin-cadastro-apelido-${info.project.name}.png`,
    );

    await sheet.getByRole('button', { name: 'Aprovar' }).click();
    if (browserName === 'chromium') {
      const dialog = page.getByRole('dialog', { name: 'Confirmar com passkey' });
      await dialog.getByRole('button', { name: 'Confirmar' }).click();
    }
    await expect(page.getByText('Computador PC de casa conectado.')).toBeVisible();

    const approvals = devices.requests.filter((r) => r.path === '/pairing/approve');
    expect(approvals.at(-1)?.body).toEqual({
      userCode: 'BCDF2345',
      name: 'PC de casa',
      tvName: 'Sala',
      tvMemberIds: [],
    });
  });

  test('cancelar a passkey não pareia nem repete o pedido', async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium', 'a passkey virtual só existe no Chromium');
    devices.openCodes.add('BCDF2345');
    await openDevices(page, browserName);

    await page.getByRole('button', { name: 'Conectar Computador' }).click();
    const sheet = page.getByRole('dialog', { name: 'Conectar Computador' });
    await typeCode(page, 'BCDF-2345');
    await sheet.getByRole('button', { name: 'Aprovar' }).click();
    const dialog = page.getByRole('dialog', { name: 'Confirmar com passkey' });
    await dialog.getByRole('button', { name: 'Cancelar' }).click();

    await expect(
      page.getByText('A aprovação não foi confirmada com a passkey. Nada foi conectado.'),
    ).toBeVisible();
    expect(devices.requests.filter((r) => r.path === '/pairing/approve')).toHaveLength(1);
    expect(identity.requests.some((r) => r.path === '/step-up/complete')).toBe(false);
    expect(devices.agents).toHaveLength(0);
    // A folha continua aberta para tentar de novo.
    await expect(sheet).toBeVisible();
  });

  test('explica código inválido ou vencido e excesso de tentativas', async ({
    page,
    browserName,
  }) => {
    await openDevices(page, browserName);
    identity.stepUpValid = true;
    await page.getByRole('button', { name: 'Conectar Computador' }).click();
    const sheet = page.getByRole('dialog', { name: 'Conectar Computador' });

    await typeCode(page, 'BCDF-2345');
    await sheet.getByRole('button', { name: 'Aprovar' }).click();
    await expect(sheet.getByText('Código inválido, vencido, já usado ou recusado.')).toBeVisible();

    await typeCode(page, RATE_LIMITED_CODE);
    await sheet.getByRole('button', { name: 'Aprovar' }).click();
    await expect(
      sheet.getByText('Muitas tentativas seguidas. Tente de novo em 7 s.'),
    ).toBeVisible();
    expect(devices.agents).toHaveLength(0);
  });

  test('tocar no fundo fecha a folha de pareamento e devolve o foco ao botão que a abriu', async ({
    page,
    browserName,
  }) => {
    await openDevices(page, browserName);
    const opener = page.getByRole('button', { name: 'Conectar Computador' });
    await opener.focus(); // o WebKit não dá foco ao botão no toque; pelo teclado há para onde voltar
    await page.keyboard.press('Enter');
    const sheet = page.getByRole('dialog', { name: 'Conectar Computador' });
    await expect(sheet).toBeVisible();

    await sheet.getByRole('heading', { name: 'Conectar Computador' }).click();
    await expect(sheet).toBeVisible(); // toque dentro da folha não fecha
    await page.mouse.click(4, 4); // fora do retângulo da folha
    await expect(sheet).toHaveCount(0);
    await expect(opener).toBeFocused();
    expect(devices.requests.some((r) => r.path === '/pairing/approve')).toBe(false);
  });

  test('recusa um código sem pedir a passkey', async ({ page, browserName }) => {
    devices.openCodes.add('BCDF2345');
    await openDevices(page, browserName);
    await page.getByRole('button', { name: 'Conectar Computador' }).click();
    const sheet = page.getByRole('dialog', { name: 'Conectar Computador' });
    await typeCode(page, 'bcdf2345');
    await sheet.getByRole('button', { name: 'Recusar Código' }).click();

    await expect(page.getByText('Código recusado. Nenhum computador foi conectado.')).toBeVisible();
    await expect(sheet).toHaveCount(0);
    expect(devices.requests.filter((r) => r.path === '/pairing/deny')).toHaveLength(1);
    expect(devices.requests.some((r) => r.path === '/pairing/approve')).toBe(false);
    expect(identity.requests.some((r) => r.path.startsWith('/step-up'))).toBe(false);
    expect(devices.openCodes.size).toBe(0);
  });

  test('revoga sem passkey, com confirmação em linha', async ({ page, browserName }) => {
    devices.agents.push(storedAgent());
    await openDevices(page, browserName);
    await expect(page.locator('.item .name')).toHaveText(['PC de casa']);

    await page.getByRole('button', { name: 'Tirar o acesso de PC de casa' }).click();
    await expect(
      page.getByText('Tirar o acesso de PC de casa? Ele para de receber comandos na hora.'),
    ).toBeVisible();
    expect(devices.requests.some((r) => r.path.endsWith('/revoke'))).toBe(false);
    await page.getByRole('button', { name: 'Tirar o Acesso', exact: true }).click();

    await expect(page.getByText('Acesso do computador removido.')).toBeVisible();
    await expect(page.locator('.item .chip')).toHaveText('Sem acesso');
    await expect(page.getByRole('button', { name: /^Tirar o acesso/i })).toHaveCount(0);
    expect(devices.agents[0].revoked).toBe(true);
    expect(identity.requests.some((r) => r.path.startsWith('/step-up'))).toBe(false);
    await expect(page.getByRole('dialog', { name: 'Confirmar com passkey' })).toHaveCount(0);

    const { violations } = await new AxeBuilder({ page }).analyze();
    expect(seriousViolations(violations)).toEqual([]);
  });

  test('sem rede, parear e revogar ficam desabilitados e a tela explica', async ({
    page,
    context,
    browserName,
  }) => {
    devices.agents.push(storedAgent());
    await openDevices(page, browserName);
    await expect(page.getByRole('button', { name: 'Conectar Computador' })).toBeEnabled();

    await context.setOffline(true);
    await expect(page.getByRole('button', { name: 'Conectar Computador' })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Tirar o acesso de PC de casa' })).toBeDisabled();
    await expect(page.getByText('Sem conexão: isto precisa de rede.')).toBeVisible();

    await context.setOffline(false);
    await expect(page.getByRole('button', { name: 'Conectar Computador' })).toBeEnabled();
  });

  test('avisa a falha de atualização numa linha, cabe na tela e some ao dispensar', async ({
    page,
    browserName,
  }, info) => {
    devices.agents.push(storedAgent({ id: 'a1', slug: 'pc-casa', name: 'PC de casa' }));
    devices.alerts.push({
      id: 'u1',
      agentId: 'a1',
      agentName: 'PC de casa',
      detectedAt: '2026-10-31T14:30:00Z',
      lastSeenAt: null,
      recoveredAt: null,
      kind: 'update_failed',
      detail: 'não atualizei agora: sem rede',
    });
    await openDevices(page, browserName, false);

    const alert = page.locator('.alert');
    await expect(alert.locator('strong')).toHaveText('Falha de Atualização');
    await expect(alert).toContainText('PC de casa, em ');
    await expect(alert).toHaveClass(/warn/);
    // O título cabe numa linha: a altura do texto em destaque é a de uma linha só.
    const lines = await alert
      .locator('strong')
      .evaluate(
        (node) =>
          node.getBoundingClientRect().height / parseFloat(getComputedStyle(node).lineHeight),
      );
    expect(lines).toBeLessThan(1.5);
    await expectNoHorizontalScroll(page);
    await settle(page);
    await screenshot(page, info.outputPath('devices-update-alert.png'));
    const { violations } = await new AxeBuilder({ page }).analyze();
    expect(seriousViolations(violations)).toEqual([]);

    await alert.getByRole('button', { name: 'Dispensar' }).click();
    await expect(page.locator('.alert')).toHaveCount(0);
    expect(
      devices.requests.some((r) => r.method === 'POST' && r.path === '/agent-alerts/u1/seen'),
    ).toBe(true);
  });

  test('explica por que um computador desligado não conseguiu iniciar ou foi recusado', async ({
    page,
    browserName,
  }) => {
    const refused = '00000000-0000-4000-8000-000000000002';
    const quiet = '00000000-0000-4000-8000-000000000003';
    devices.agents.push(
      storedAgent({ connected: false, lastSeenAt: '2026-10-18T15:30:00Z' }),
      storedAgent({
        id: refused,
        slug: 'agent:notebook-antigo',
        name: 'Notebook antigo',
        connected: false,
        lastSeenAt: '2026-10-18T15:30:00Z',
      }),
      storedAgent({
        id: quiet,
        slug: 'agent:pc-do-quarto',
        name: 'PC do quarto',
        connected: false,
        lastSeenAt: '2026-10-18T15:30:00Z',
      }),
      storedAgent({
        id: '00000000-0000-4000-8000-000000000004',
        slug: 'agent:pc-ligado',
        name: 'PC ligado',
        connected: true,
      }),
    );
    const none = {
      detail: null,
      firstFailAt: null,
      count: 1,
      verified: false,
      version: null,
      os: null,
    };
    devices.beacons.push(
      {
        agentId: '00000000-0000-4000-8000-000000000001',
        stage: 'child_spawn',
        code: 'blocked_sac',
        at: '2026-10-20T09:00:00Z',
        rejectReason: null,
        rejectedAt: null,
        ...none,
      },
      {
        agentId: refused,
        stage: null,
        code: null,
        at: null,
        rejectReason: 'invalid_token',
        rejectedAt: '2026-10-20T09:00:00Z',
        ...none,
      },
      // Pista antiga, de antes do último contato: não conta.
      {
        agentId: quiet,
        stage: 'bootstrap',
        code: 'crash_loop',
        at: '2026-10-01T09:00:00Z',
        rejectReason: null,
        rejectedAt: null,
        ...none,
      },
      // Computador conectado: a pista não aparece.
      {
        agentId: '00000000-0000-4000-8000-000000000004',
        stage: 'bootstrap',
        code: 'crash_loop',
        at: '2026-10-20T09:00:00Z',
        rejectReason: null,
        rejectedAt: null,
        ...none,
      },
    );
    await openDevices(page, browserName, false);

    await expect(page.locator('.item').first().locator('.startup')).toContainText(
      'Não conseguiu iniciar: o Windows bloqueou o programa',
    );
    await expect(page.locator('.item').nth(1).locator('.startup')).toContainText(
      'Credencial recusada',
    );
    await expect(page.locator('.item').nth(1).locator('.startup')).toContainText('não verificado');
    // Estado nunca só por cor: a marca "!" acompanha o texto.
    await expect(page.locator('.item').first().locator('.startup-mark')).toHaveText('!');
    await expect(page.locator('.item').nth(2).locator('.startup')).toHaveCount(0);
    await expect(page.locator('.item').nth(2).locator('.connection')).toContainText(
      'Sem contato desde',
    );
    await expect(page.locator('.item').nth(3).locator('.startup')).toHaveCount(0);
    await expectNoHorizontalScroll(page);
    const { violations } = await new AxeBuilder({ page }).analyze();
    expect(seriousViolations(violations)).toEqual([]);
  });

  test('mostra versão, sistema, TV e conexão de cada dispositivo', async ({
    page,
    browserName,
  }, info) => {
    devices.agents.push(
      storedAgent(),
      storedAgent({
        id: '00000000-0000-4000-8000-000000000002',
        slug: 'agent:notebook-antigo',
        name: 'Notebook antigo',
        connected: false,
        agentVersion: null,
        agentBuild: null,
        os: null,
        tvKind: null,
        tvHost: null,
        canReadLogs: false,
        canMaintain: false,
      }),
    );
    await openDevices(page, browserName, false);
    const first = page.locator('.item').first();
    // A manutenção começa dobrada: o estado do computador cabe numa olhada.
    await expect(first.locator('details.maintenance')).not.toHaveAttribute('open', '');
    await expect(first.locator('.version')).toHaveText('Versão 0.1.0');
    await expect(first).toContainText('Sistema: Windows 11 (10.0.26200)');
    await expect(first.locator('.tv')).toHaveText('Android TV · 192.168.0.20');
    await expect(first.locator('.connection')).toHaveText('Conectado agora');
    await expect(page.locator('.item .last-seen')).toHaveCount(0);
    const second = page.locator('.item').nth(1);
    await expect(second.locator('.connection')).toHaveText(
      /Sem contato desde \d{2}\/\d{2}, \d{2}:\d{2}/,
    );
    await expect(second.locator('.version')).toHaveCount(0);
    // Desconectado: não há a quem pedir registro, atualização ou reinício.
    await expect(second.locator('button.view-log')).toBeDisabled();
    await expect(second.locator('button.revoke')).toBeEnabled();
    await expectNoHorizontalScroll(page);
    await settle(page);
    await screenshot(page, info.outputPath('devices-info.png'));
    const { violations } = await new AxeBuilder({ page }).analyze();
    expect(seriousViolations(violations)).toEqual([]);
  });

  test('a dobra "Mais Ações" abre pela linha toda e entra sem movimento para quem pediu menos', async ({
    page,
    browserName,
  }) => {
    devices.agents.push(storedAgent());
    await openDevices(page, browserName, false);
    const fold = page.locator('details.maintenance');
    const line = fold.locator('summary');
    const [box, outer] = [(await line.boundingBox())!, (await fold.boundingBox())!];
    expect(box.height).toBeGreaterThanOrEqual(43.5);
    // Fechada, a dobra é só a linha: sem sobra vazia embaixo do texto.
    expect(outer.height - box.height).toBeLessThanOrEqual(2);
    await expect(line).toHaveCSS('display', 'flex');
    await page.mouse.click(box.x + box.width - 8, box.y + box.height / 2);
    await expect(fold.getByRole('button', { name: /^Ver registro/i })).toBeVisible();
    const motion = () =>
      page.locator('.maintenance-body').evaluate((body) => getComputedStyle(body).animationName);
    expect(await motion()).toBe('ui-rise');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    expect(await motion()).toBe('none');
  });

  test('mostra o estado da atualização: em dia, pendente, falha, voltou e agente antigo', async ({
    page,
    browserName,
  }, info) => {
    const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
    devices.agents.push(
      storedAgent({ update: storedUpdate() }),
      storedAgent({
        id: id(2),
        slug: 'agent:pendente',
        name: 'PC pendente',
        update: storedUpdate({ state: 'pending', latestSha: NEWER_SHA }),
      }),
      storedAgent({
        id: id(3),
        slug: 'agent:falhou',
        name: 'PC que falhou',
        update: storedUpdate({
          state: 'failed',
          latestSha: NEWER_SHA,
          reason: 'não consegui baixar o pacote (ConnectError)',
        }),
      }),
      storedAgent({
        id: id(4),
        slug: 'agent:voltou',
        name: 'PC que voltou',
        update: storedUpdate({
          state: 'blocked',
          latestSha: NEWER_SHA,
          blockedSha: NEWER_SHA,
          rolledBack: true,
        }),
      }),
      storedAgent({
        id: id(5),
        slug: 'agent:antigo',
        name: 'PC com agente antigo',
        agentBuild: null,
        canReadLogs: false,
        canMaintain: false,
        update: null,
      }),
    );
    await openDevices(page, browserName);

    const state = (n: number) => page.locator('.item').nth(n).locator('.update-state');
    await expect(state(0)).toHaveText('Atualizado');
    await expect(page.locator('.item').nth(0).locator('.update-installed')).toContainText(
      'Instalada em',
    );
    await expect(page.locator('.item').nth(0).locator('.update-newest')).toHaveCount(0);
    await expect(state(1)).toContainText('Atualização pendente: próxima checagem em');
    await expect(page.locator('.item').nth(1).locator('.update-newest')).toContainText(
      'Há uma versão nova disponível',
    );
    await expect(state(2)).toContainText('Falhou: não consegui baixar o pacote (ConnectError)');
    await expect(page.locator('.item').nth(2).locator('.update-check')).toContainText('falhou');
    await expect(state(3)).toContainText('bloqueada');
    await expect(page.locator('.item').nth(3).locator('.update-rollback')).toContainText(
      'não será instalada de novo',
    );
    await expect(state(4)).toHaveText('Versão desconhecida: atualize o programa');
    await expect(page.locator('.item').nth(4).locator('.update-installed')).toHaveCount(0);
    await expectNoHorizontalScroll(page);
    await settle(page);
    await screenshot(page, info.outputPath('devices-update-state.png'), { fullPage: true });
    const { violations } = await new AxeBuilder({ page }).analyze();
    expect(seriousViolations(violations)).toEqual([]);
  });

  test('ver registro: folha com o texto monoespaçado, rolagem, copiar e atualizar', async ({
    page,
    browserName,
  }, info) => {
    // O papel de transferência de teste é um dublê: igual nos dois navegadores, sem pedir permissão.
    await page.addInitScript(() => {
      (window as unknown as { copied: string[] }).copied = [];
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          writeText: (text: string) => {
            (window as unknown as { copied: string[] }).copied.push(text);
            return Promise.resolve();
          },
        },
      });
    });
    devices.agents.push(storedAgent());
    await openDevices(page, browserName);

    await page.getByRole('button', { name: 'Ver registro de PC de casa' }).click();
    const sheet = page.getByRole('dialog', { name: 'Registro de PC de casa' });
    await expect(sheet).toBeVisible();
    const output = sheet.getByLabel('Registro do computador');
    await expect(output).toContainText('linha 120 do registro');
    await expect(sheet).toContainText('120 linhas, as mais recentes.');
    // Começa no fim: a última linha está à vista e a primeira, rolada para cima.
    await expect
      .poll(() => output.evaluate((el) => el.scrollTop + el.clientHeight >= el.scrollHeight - 2))
      .toBe(true);
    expect(
      await output.evaluate((el) => getComputedStyle(el).fontFamily.toLowerCase().includes('mono')),
    ).toBe(true);
    // Linhas compridas rolam dentro do bloco: a página não ganha rolagem lateral.
    expect(await output.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
    await expectNoHorizontalScroll(page);
    await settle(page);
    await screenshot(page, info.outputPath('devices-log-sheet.png'));
    const { violations } = await new AxeBuilder({ page }).analyze();
    expect(seriousViolations(violations)).toEqual([]);

    await sheet.getByRole('button', { name: 'Copiar' }).click();
    await expect(sheet.getByText('Copiado.')).toBeVisible();
    expect(await page.evaluate(() => (window as unknown as { copied: string[] }).copied)).toEqual([
      DEFAULT_LOG,
    ]);

    devices.log = { text: 'só esta linha', truncated: true };
    await sheet.getByRole('button', { name: 'Atualizar' }).click();
    await expect(output).toHaveText('só esta linha');
    await expect(sheet).toContainText('Só o fim coube no espaço disponível.');
    expect(devices.requests.filter((r) => r.path.endsWith('/logs'))).toHaveLength(2);
    expect(devices.requests.find((r) => r.path.endsWith('/logs'))?.body).toEqual({ lines: 300 });

    await sheet.getByRole('button', { name: 'Fechar' }).click();
    await expect(sheet).toHaveCount(0);
    // Ver o registro não pede passkey.
    expect(identity.requests.some((r) => r.path.startsWith('/step-up'))).toBe(false);
  });

  test('ver registro de um agente antigo manda atualizar o agente', async ({
    page,
    browserName,
  }, info) => {
    devices.agents.push(storedAgent({ canReadLogs: false, canMaintain: false }));
    await openDevices(page, browserName);

    await page.getByRole('button', { name: 'Ver registro de PC de casa' }).click();
    await expect(
      page.getByText(/Atualize o programa ou espere: ele se atualiza sozinho/),
    ).toBeVisible();
    await expect(page.getByRole('dialog', { name: /Registro de/ })).toHaveCount(0);
    // A lista já sabia: nenhum pedido foi gasto à toa.
    expect(devices.requests.some((r) => r.path.endsWith('/logs'))).toBe(false);
    await expectNoHorizontalScroll(page);
    await settle(page);
    await screenshot(page, info.outputPath('devices-log-outdated.png'));
  });

  test('o registro explica um agente que não respondeu', async ({ page, browserName }) => {
    devices.agents.push(storedAgent());
    devices.log = { problem: { status: 504, kind: 'agent-timeout' } };
    await openDevices(page, browserName);

    await page.getByRole('button', { name: 'Ver registro de PC de casa' }).click();
    const sheet = page.getByRole('dialog', { name: 'Registro de PC de casa' });
    await expect(sheet.getByRole('alert')).toContainText('O computador não respondeu a tempo.');
    await expect(sheet.getByRole('button', { name: 'Copiar' })).toBeDisabled();
    devices.log = { text: 'voltou' };
    await sheet.getByRole('button', { name: 'Atualizar' }).click();
    await expect(sheet.getByLabel('Registro do computador')).toHaveText('voltou');
  });

  for (const [action, label, question, done] of [
    [
      'update',
      'Atualizar agora: PC de casa',
      'Atualizar o programa de PC de casa agora? Se houver versão nova, ele reinicia sozinho em até 15 segundos.',
      'Pedido de atualização enviado.',
    ],
    [
      'restart',
      'Reiniciar o programa de PC de casa',
      'Reiniciar o programa de PC de casa? Ele sai do ar por alguns segundos e volta sozinho.',
      'Pedido de reinício enviado.',
    ],
    [
      'rollback',
      'Voltar para a versão anterior de PC de casa',
      'Voltar o programa de PC de casa para a versão anterior? A versão de agora não será usada de novo e ele reinicia sozinho em até 15 segundos.',
      'Pedido enviado. O programa volta para a versão anterior',
    ],
  ] as const) {
    test(`${label}: confirma na tela, pede a passkey e avisa o agente`, async ({
      page,
      browserName,
    }, info) => {
      devices.agents.push(
        storedAgent({
          canRollback: true,
          update: storedUpdate({ previousSha: PREVIOUS_SHA }),
        }),
      );
      await openDevices(page, browserName);
      // No WebKit não há autenticador virtual: só o passo da passkey é pulado (a confirmação já vale).
      if (browserName !== 'chromium') identity.stepUpValid = true;

      await page.getByRole('button', { name: label }).click();
      await expect(page.getByText(question)).toBeVisible();
      expect(devices.requests.some((r) => r.path.endsWith('/maintenance'))).toBe(false);
      await expectNoHorizontalScroll(page);
      await settle(page);
      await screenshot(page, info.outputPath(`devices-${action}-confirm.png`));

      await page.getByRole('button', { name: 'Confirmar', exact: true }).click();
      if (browserName === 'chromium') {
        const dialog = page.getByRole('dialog', { name: 'Confirmar com passkey' });
        await expect(dialog).toBeVisible();
        await expect(dialog).toContainText('atualizar ou reiniciar um computador à distância');
        await dialog.getByRole('button', { name: 'Confirmar' }).click();
      }

      await expect(page.getByText(done)).toBeVisible();
      const calls = devices.requests.filter((r) => r.path.endsWith('/maintenance'));
      // No Chromium o primeiro pedido volta 403 e o segundo, depois da passkey, é aceito.
      expect(calls.map((r) => r.body)).toEqual(
        Array(browserName === 'chromium' ? 2 : 1).fill({ action }),
      );
      await expect(page.getByText(question)).toHaveCount(0);
      await expectNoHorizontalScroll(page);
      // O aviso entra com animação: o contraste só vale depois que ela assenta.
      await settle(page);
      const { violations } = await new AxeBuilder({ page }).analyze();
      expect(seriousViolations(violations)).toEqual([]);
    });
  }

  test('cancelar a passkey não atualiza nem reinicia nada', async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium', 'a passkey virtual só existe no Chromium');
    devices.agents.push(storedAgent());
    await openDevices(page, browserName);

    await page.getByRole('button', { name: 'Reiniciar o programa de PC de casa' }).click();
    await page.getByRole('button', { name: 'Confirmar', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Confirmar com passkey' });
    await dialog.getByRole('button', { name: 'Cancelar' }).click();

    await expect(
      page.getByText('A ação não foi confirmada com a passkey. Nada foi feito.'),
    ).toBeVisible();
    expect(devices.requests.filter((r) => r.path.endsWith('/maintenance'))).toHaveLength(1);
    expect(identity.requests.some((r) => r.path === '/step-up/complete')).toBe(false);
  });

  test('cancelar a confirmação em linha não pede passkey nem manda nada', async ({
    page,
    browserName,
  }) => {
    devices.agents.push(storedAgent());
    await openDevices(page, browserName);

    await page.getByRole('button', { name: 'Atualizar agora: PC de casa' }).click();
    await page.getByRole('button', { name: 'Cancelar', exact: true }).click();

    await expect(page.getByRole('button', { name: 'Atualizar agora: PC de casa' })).toBeVisible();
    expect(devices.requests.some((r) => r.path.endsWith('/maintenance'))).toBe(false);
    expect(identity.requests.some((r) => r.path.startsWith('/step-up'))).toBe(false);
  });

  test('o agente offline na hora do pedido: a tela explica sem travar', async ({
    page,
    browserName,
  }) => {
    devices.agents.push(storedAgent());
    devices.maintenanceProblem = { status: 503, kind: 'agent-offline' };
    await openDevices(page, browserName);
    if (browserName !== 'chromium') identity.stepUpValid = true;

    await page.getByRole('button', { name: 'Reiniciar o programa de PC de casa' }).click();
    await page.getByRole('button', { name: 'Confirmar', exact: true }).click();
    if (browserName === 'chromium') {
      await page
        .getByRole('dialog', { name: 'Confirmar com passkey' })
        .getByRole('button', { name: 'Confirmar' })
        .click();
    }
    await expect(
      page.getByText('O computador está desconectado. Ligue o PC e tente de novo.'),
    ).toBeVisible();
    await expect(
      page.getByRole('button', { name: 'Reiniciar o programa de PC de casa' }),
    ).toBeVisible();
  });
});

test('a conta vê o botão de liberar só nos próprios PCs que aceitam agora', async ({
  page,
}, info) => {
  identity.guests.push({
    id: '00000000-0000-4000-8000-0000000000aa',
    displayName: GUEST.displayName,
    email: GUEST.email,
    password: GUEST.password,
    createdAt: '2026-10-19T15:00:00Z',
    disabledAt: null,
    permissions: ['module:pc'],
  });
  identity.role = 'guest';
  identity.loggedIn = true;
  const second = storedAgent({ id: '00000000-0000-4000-8000-000000000002', name: 'Notebook' });
  devices.agents.push(storedAgent({ canUnlock: true }), second);
  await page.route('**/api/v1/devices/info', (route) =>
    route.fulfill({ json: { features: ['pc.unlock.v1'] } }),
  );
  await page.route('**/api/v1/devices/agents/*/unlock-trust', (route) =>
    route.fulfill({ json: { device: 'agent-pc', keys: ['k'], code: '7KQ2-M4TD-0XPA-9BCE' } }),
  );
  await page.route('**/api/v1/identity/passkeys', (route) =>
    route.fulfill({
      json: [{ id: 'p1', name: 'Celular', createdAt: '2026-10-19T15:00:00Z', lastUsedAt: null }],
    }),
  );

  const approve = page.getByRole('button', { name: /^Liberar Tela de Bloqueio/ });
  await page.goto('/ajustes/dispositivos');
  await expect(approve).toHaveCount(1);
  await expect(approve).toHaveAccessibleName('Liberar Tela de Bloqueio de PC de casa');

  second.canUnlock = true;
  await page.reload();
  await expect(approve).toHaveCount(2);
  await expectNoHorizontalScroll(page);
  await settle(page);
  await screenshot(page, `test-results/devices-own-unlock-${info.project.name}.png`);
  const { violations } = await new AxeBuilder({ page }).analyze();
  expect(seriousViolations(violations)).toEqual([]);
});
