import AxeBuilder from '@axe-core/playwright';
import { GUEST, IdentityMock, mockIdentityApi } from '../auth/identity-mock';
import { expect, expectNoHorizontalScroll, screenshot, test } from '../fixtures';
import { settle } from '../screens/screen-helpers';
import { DevicesMock, mockDevicesApi, pinConnectorOffer, storedAgent } from './devices-mock';

const WINDOWS_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';
const GUEST_ID = '00000000-0000-4000-8000-000000000051';
const EDGE_UA = `${WINDOWS_UA} Edg/130.0.0.0`;
const IPHONE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
const MAC_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';
const STEP_TITLES = ['Abra o arquivo baixado', 'Permita no Windows', 'Aponte o celular para o QR'];

// A API é simulada pelas rotas do Playwright, que não enxergam o que passa pelo service worker.
test.use({ serviceWorkers: 'block' });

let identity: IdentityMock;
let devices: DevicesMock;

test.beforeEach(async ({ context }) => {
  identity = await mockIdentityApi(context);
  devices = await mockDevicesApi(context, identity);
  await pinConnectorOffer(context);
});

function seriousViolations(violations: { id: string; impact?: string | null }[]) {
  return violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => v.id);
}

function seedGuest(permissions: string[]) {
  identity.guests.push({
    id: GUEST_ID,
    displayName: GUEST.displayName,
    email: GUEST.email,
    password: GUEST.password,
    createdAt: '2026-10-19T15:00:00Z',
    disabledAt: null,
    permissions,
  });
  identity.role = 'guest';
  identity.loggedIn = true;
}

test.describe('página pública /conectar', () => {
  test.describe('com o instalador publicado', () => {
    test.use({ userAgent: WINDOWS_UA });

    test('oferece o uniover.exe baixado do próprio site, sem passar pelo GitHub', async ({
      page,
      context,
    }) => {
      await context.unroute('**/conectar/instalador.json');
      await page.goto('/conectar');
      const link = page.getByRole('link', { name: 'Baixar para Windows' });
      await expect(link).toHaveAttribute('href', '/conectar/uniover.exe');
      await expect(page.locator('.file')).toContainText('uniover.exe');
    });
  });

  test.describe('no Windows', () => {
    test.use({ userAgent: WINDOWS_UA });

    test('sem login: baixa o arquivo oferecido, mostra os passos e, ao baixar, a ajuda dos avisos', async ({
      page,
    }, info) => {
      await page.goto('/conectar');
      await expect(page).toHaveURL(/\/conectar$/);
      await expect(
        page.getByRole('heading', { level: 1, name: 'Instale no Seu PC' }),
      ).toBeVisible();
      await expect(page.getByText('pelo celular.')).toHaveCount(0);

      const link = page.getByRole('link', { name: 'Baixar para Windows' });
      await expect(link).toHaveAttribute('href', '/conectar/conectar-uniover.cmd');
      await expect(link).toHaveAttribute('download', 'conectar-uniover.cmd');
      expect((await link.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      await expect(page.locator('.file')).toHaveText('conectar-uniover.cmd · Windows 10 ou 11');

      // Uma só ação principal na tela; os passos combinam com o arquivo oferecido (o conector, até o .exe sair).
      await expect(page.locator('.ui-btn.primary')).toHaveCount(1);
      await expect(page.locator('ol.steps .step-title')).toHaveText(STEP_TITLES);
      await expect(page.locator('.others button')).toHaveText(['Mac', 'Linux']);

      // O que será instalado e como conferir o arquivo ficam recolhidos e abrem com um toque.
      const installed = page.locator('details.more', { hasText: 'O Que Será Instalado' });
      await expect(installed.getByText('Aplicativos instalados')).toBeHidden();
      await installed.locator('summary').click();
      await expect(installed.getByText('Aplicativos instalados')).toBeVisible();
      expect((await installed.locator('summary').boundingBox())!.height).toBeGreaterThanOrEqual(44);
      const check = page.locator('details.more', { hasText: 'Conferir o Arquivo' });
      await check.locator('summary').click();
      await expect(check.getByText('Bloco de Notas')).toBeVisible();

      // O bloco fica centrado na janela.
      const card = (await page.locator('app-auth-layout .card').boundingBox())!;
      const width = page.viewportSize()!.width;
      expect(Math.abs(card.x - (width - card.x - card.width))).toBeLessThanOrEqual(2);

      // Nenhuma chamada à API de dispositivos sem conta: a página é pública.
      expect(devices.requests).toHaveLength(0);
      await expectNoHorizontalScroll(page);
      await settle(page);
      await screenshot(page, info.outputPath('conectar-windows.png'));
      const { violations } = await new AxeBuilder({ page }).analyze();
      expect(seriousViolations(violations)).toEqual([]);

      await expect(page.locator('app-download-help')).toHaveCount(0);
      const [download] = await Promise.all([page.waitForEvent('download'), link.click()]);
      expect(download.suggestedFilename()).toBe('conectar-uniover.cmd');
      const help = page.locator('app-download-help');
      await expect(
        help.getByText('Download iniciado. Quando terminar, abra o arquivo conectar-uniover.cmd.'),
      ).toBeVisible();
      await expect(help.getByRole('heading', { name: 'Se o Chrome Avisar' })).toBeVisible();
      await expect(help.getByRole('heading', { name: 'Se o Windows Avisar' })).toBeVisible();
      await expect(help.getByText('Mais informações', { exact: false })).toBeVisible();
      await expect(help.getByText('Executar assim mesmo', { exact: false })).toBeVisible();
      await expectNoHorizontalScroll(page);
      const after = await new AxeBuilder({ page }).analyze();
      expect(seriousViolations(after.violations)).toEqual([]);
    });

    test('sem login oferece Entrar (e voltar aqui), além do download sem conta', async ({
      page,
    }) => {
      await page.goto('/conectar');
      const login = page.getByRole('link', { name: 'Entrar' });
      await expect(login).toHaveAttribute('href', '/entrar?next=%2Fconectar');
      await expect(page.getByRole('link', { name: 'Baixar para Windows' })).toBeVisible();
      await expect(page.getByText('Você entrou como')).toHaveCount(0);

      await login.click();
      await expect(page).toHaveURL(/\/entrar\?next=%2Fconectar$/);
    });

    test('logado mostra quem é e, com o PC novo confirmado pelo nome, vira "conectado"', async ({
      page,
    }, info) => {
      identity.loggedIn = true;
      await page.goto('/conectar');
      await expect(page.getByRole('link', { name: 'Baixar para Windows' })).toBeVisible();
      await expect(page.locator('app-shell')).toHaveCount(0);
      await expect(page.getByText(`Você entrou como ${identity.owner.displayName}.`)).toBeVisible();
      await expect(page.getByRole('link', { name: 'Entrar' })).toHaveCount(0);
      await expect(page.locator('ol.steps .step-title')).toHaveText(STEP_TITLES);
      await expect
        .poll(() => devices.requests.filter((r) => r.path === '/agents').length)
        .toBeGreaterThan(0);

      // O celular aprova: o computador novo é oferecido pelo nome, sem recarregar nem trocar a tela.
      devices.agents.push(
        storedAgent({
          name: 'Computador da Sala',
          connected: true,
          createdAt: new Date().toISOString(),
        }),
      );
      const use = page.getByRole('button', { name: 'É Este Computador' });
      await expect(use).toBeVisible({ timeout: 15_000 });
      await expect(use).toHaveAccessibleDescription(/Computador da Sala acabou de ser aprovado/);
      await expect(page.getByRole('link', { name: 'Baixar para Windows' })).toBeVisible();
      await use.click();
      await expect(
        page.getByRole('heading', { level: 1, name: 'Computador da Sala Está Conectado' }),
      ).toBeFocused();
      await expect(
        page.getByRole('status').filter({ hasText: 'Computador da Sala' }),
      ).toBeVisible();
      await expect(page.getByRole('link', { name: 'Baixar para Windows' })).toHaveCount(0);
      await expect(page.getByRole('link', { name: 'Ver Dispositivos' })).toHaveAttribute(
        'href',
        '/ajustes/dispositivos',
      );
      await expectNoHorizontalScroll(page);
      await settle(page);
      await screenshot(page, info.outputPath('conectar-conectado.png'));
      const { violations } = await new AxeBuilder({ page }).analyze();
      expect(seriousViolations(violations)).toEqual([]);
    });
  });

  test.describe('no Windows com o Edge', () => {
    test.use({ userAgent: EDGE_UA });

    test('a ajuda mostra a captura real do aviso e ela cabe no cartão', async ({ page }) => {
      await page.goto('/conectar');
      await page.getByRole('link', { name: 'Baixar para Windows' }).click();
      const help = page.locator('app-download-help');
      await expect(help.getByRole('heading', { name: 'Se o Edge Avisar' })).toBeVisible();
      const shot = help.getByRole('img', { name: 'Captura real do aviso do navegador' });
      await shot.scrollIntoViewIfNeeded();
      await expect
        .poll(() => shot.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth))
        .toBe(360);
      await expectNoHorizontalScroll(page);
    });
  });

  test.describe('em outro computador', () => {
    test.use({
      userAgent: MAC_UA,
      viewport: { width: 1366, height: 768 },
      isMobile: false,
      hasTouch: false,
    });

    test('no Mac mostra a mesma estrutura, diz que ainda não há programa e não oferece download', async ({
      page,
    }, info) => {
      await page.goto('/conectar');
      await expect(
        page.getByRole('heading', { level: 1, name: 'Instale no Seu Mac' }),
      ).toBeVisible();
      await expect(
        page.getByText('Ainda não há programa para Mac.', { exact: false }),
      ).toBeVisible();
      await expect(page.getByRole('link', { name: 'Baixar para Windows' })).toHaveCount(0);
      await expect(page.locator('.address')).toHaveText(/\/conectar$/);
      await expect(page.locator('.others button')).toHaveText(['Windows', 'Linux']);
      await expectNoHorizontalScroll(page);
      await settle(page);
      await screenshot(page, info.outputPath('conectar-other.png'));

      await page.locator('.others button', { hasText: 'Linux' }).click();
      await expect(
        page.getByRole('heading', { level: 1, name: 'Instale no Seu Computador' }),
      ).toBeVisible();
      await expect(
        page.getByText('Ainda não há programa para Linux.', { exact: false }),
      ).toBeVisible();
      await page.locator('.others button', { hasText: 'Windows' }).click();
      await expect(page.getByRole('link', { name: 'Baixar para Windows' })).toBeVisible();
    });
  });

  test.describe('no celular', () => {
    test.use({ userAgent: IPHONE_UA, viewport: { width: 390, height: 664 } });

    test('manda abrir no computador com Windows e mostra o endereço desta página', async ({
      page,
    }, info) => {
      await page.goto('/conectar');
      await expect(
        page.getByRole('heading', { level: 1, name: 'Abra no Computador' }),
      ).toBeVisible();
      await expect(
        page.getByText('Abra esta página no computador com Windows que você quer conectar.', {
          exact: false,
        }),
      ).toBeVisible();
      await expect(page.getByRole('link', { name: 'Baixar para Windows' })).toHaveCount(0);
      await expect(page.locator('.address')).toHaveText(/\/conectar$/);
      await expectNoHorizontalScroll(page);
      await settle(page);
      await screenshot(page, info.outputPath('conectar-phone.png'));
      const { violations } = await new AxeBuilder({ page }).analyze();
      expect(seriousViolations(violations)).toEqual([]);
    });
  });

  test('abre direto pelo endereço, sem passar pela tela de login', async ({ page }) => {
    await page.goto('/conectar');
    await expect(page).toHaveURL(/\/conectar$/);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(page).not.toHaveURL(/\/entrar/);
  });
});

test.describe('convidado com a TV', () => {
  test.use({ userAgent: WINDOWS_UA });

  test('vê o botão de baixar o conector em Dispositivos e aprova só o próprio PC, sem lista', async ({
    page,
  }, info) => {
    seedGuest(['module:tv', 'tv:control']);
    await page.goto('/ajustes');
    await page.getByRole('link', { name: /^Dispositivos/ }).click();
    await expect(page).toHaveURL(/\/ajustes\/dispositivos$/);

    await expect(page.getByRole('button', { name: 'Aprovar Este Computador' })).toBeVisible();
    await expect(page.getByText('Peça ao administrador para aprovar.')).toHaveCount(0);
    const link = page.getByRole('link', { name: 'Baixar Programa' });
    await expect(link).toHaveAttribute('href', '/conectar/conectar-uniover.cmd');
    await expect(page.getByRole('button', { name: 'Conectar Computador' })).toHaveCount(0);
    expect(devices.requests).toHaveLength(0);
    await expectNoHorizontalScroll(page);
    await settle(page);
    await screenshot(page, info.outputPath('guest-download.png'));
  });

  test('sem a TV não ganha o botão nem a linha em Configurações', async ({ page }) => {
    seedGuest(['module:training']);
    await page.goto('/ajustes/dispositivos');
    await expect(page.getByText('Peça ao administrador para aprovar.')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Baixar Programa' })).toHaveCount(0);
    await page.goto('/ajustes');
    await expect(page.getByRole('link', { name: /^Dispositivos/ })).toHaveCount(0);
  });

  test('aprova o próprio PC: senha de novo, TV só dele e nunca a padrão', async ({
    page,
  }, info) => {
    seedGuest(['module:tv', 'tv:control']);
    devices.openCodes.add('BCDF2345');

    // É o endereço do botão "Aprovar neste computador" da página local do PC.
    await page.goto('/ajustes/dispositivos?codigo=bcdf2345');
    const sheet = page.getByRole('dialog', { name: 'Aprovar Este Computador' });
    await expect(sheet).toBeVisible();
    await expect(sheet.getByLabel('Código do computador')).toHaveValue('BCDF-2345');
    // O apelido nasce vazio (a TV se chama "TV"): nenhuma sugestão feita do nome da conta.
    await expect(sheet.getByLabel('Como Chamar Esta TV?')).toHaveValue('');
    await sheet.getByLabel('Como Chamar Esta TV?').fill('Quarto');
    // Nada de escolher pessoas: a TV é só dele.
    await expect(sheet.getByRole('switch')).toHaveCount(0);
    await expect(sheet.getByRole('button', { name: 'Aprovar' })).toBeDisabled();
    await sheet.getByLabel('Sua senha').fill(GUEST.password);
    await expectNoHorizontalScroll(page);
    await settle(page);
    await screenshot(page, info.outputPath('guest-pair-sheet.png'));
    const { violations } = await new AxeBuilder({ page }).analyze();
    expect(seriousViolations(violations)).toEqual([]);

    await sheet.getByRole('button', { name: 'Aprovar' }).click();
    await expect(
      page.getByText('Computador conectado. A sua TV já aparece no controle.'),
    ).toBeVisible();

    expect(identity.passwordConfirmations).toEqual([
      { action: 'devices.pair-self', password: GUEST.password },
    ]);
    // A senha vem antes da aprovação e esta não leva lista de pessoas.
    const approve = devices.requests.find((r) => r.path === '/pairing/approve-own')!;
    expect(approve.body).toEqual({
      userCode: 'BCDF2345',
      name: null,
      tvName: 'Quarto',
    });
    expect(devices.requests.some((r) => r.path === '/pairing/approve')).toBe(false);
    expect(devices.tvs).toEqual([
      {
        name: 'Quarto',
        agentSlug: devices.agents[0].slug,
        memberIds: [GUEST_ID],
      },
    ]);
  });

  test('a folha de aprovar este computador fecha ao tocar no fundo', async ({ page }) => {
    seedGuest(['module:tv']);
    devices.openCodes.add('BCDF2345');

    await page.goto('/ajustes/dispositivos?codigo=bcdf2345');
    const sheet = page.getByRole('dialog', { name: 'Aprovar Este Computador' });
    await expect(sheet).toBeVisible();
    await page.mouse.click(5, 5);
    await expect(sheet).toHaveCount(0);
    expect(devices.requests).toHaveLength(0);
  });

  test('senha errada não aprova nada', async ({ page }) => {
    seedGuest(['module:tv']);
    devices.openCodes.add('BCDF2345');

    await page.goto('/ajustes/dispositivos?codigo=bcdf2345');
    const sheet = page.getByRole('dialog', { name: 'Aprovar Este Computador' });
    await sheet.getByLabel('Sua senha').fill('senha-errada');
    await sheet.getByRole('button', { name: 'Aprovar' }).click();

    await expect(sheet.getByText('Senha incorreta. Confira e tente de novo.')).toBeVisible();
    expect(devices.requests.some((r) => r.path === '/pairing/approve-own')).toBe(false);
    expect(devices.agents).toEqual([]);
    expect(devices.openCodes.has('BCDF2345')).toBe(true);
  });

  test('no limite de computadores explica e pede ao administrador', async ({ page }) => {
    seedGuest(['module:tv']);
    devices.guestLimit = 0;
    devices.openCodes.add('BCDF2345');

    await page.goto('/ajustes/dispositivos?codigo=bcdf2345');
    const sheet = page.getByRole('dialog', { name: 'Aprovar Este Computador' });
    await sheet.getByLabel('Sua senha').fill(GUEST.password);
    await sheet.getByRole('button', { name: 'Aprovar' }).click();

    await expect(
      sheet.getByText('Peça ao administrador para tirar o acesso de um.', { exact: false }),
    ).toBeVisible();
    expect(devices.tvs).toEqual([]);
  });

  test('sem o código no endereço o botão abre a folha em branco', async ({ page }) => {
    seedGuest(['module:tv']);
    await page.goto('/ajustes/dispositivos');
    await page.getByRole('button', { name: 'Aprovar Este Computador' }).click();
    const sheet = page.getByRole('dialog', { name: 'Aprovar Este Computador' });
    await expect(sheet.getByLabel('Código do computador')).toHaveValue('');
    await expect(sheet.getByRole('button', { name: 'Aprovar' })).toBeDisabled();
    await sheet.getByRole('button', { name: 'Cancelar' }).click();
    await expect(sheet).toHaveCount(0);
    expect(devices.requests).toHaveLength(0);
  });
});

test.describe('aprovar com "Para Quem é a TV"', () => {
  test('marca uma pessoa: a TV nasce ligada ao agente, com ela de membro e o nome dela', async ({
    page,
  }, info) => {
    identity.loggedIn = true;
    identity.stepUpValid = true; // a passkey tem teste próprio em devices.spec.ts
    identity.guests.push({
      id: GUEST_ID,
      displayName: 'Raphael',
      email: 'raphael@exemplo.com',
      password: 'x',
      createdAt: '2026-10-19T15:00:00Z',
      disabledAt: null,
    });
    devices.openCodes.add('BCDF2345');

    await page.goto('/ajustes/dispositivos?codigo=bcdf2345');
    const sheet = page.getByRole('dialog', { name: 'Conectar Computador' });
    await expect(sheet).toBeVisible();
    const person = sheet.getByRole('switch', { name: 'Raphael' });
    await expect(person).not.toBeChecked();
    await person.check();
    await expectNoHorizontalScroll(page);
    await settle(page);
    await screenshot(page, info.outputPath('pair-for-whom.png'));

    await sheet.getByRole('button', { name: 'Aprovar' }).click();
    await expect(page.getByText('Computador PC de casa conectado.')).toBeVisible();

    expect(devices.tvs).toEqual([
      // Sem apelido a TV se chama só "TV": nem o nome do computador nem o da pessoa viram o nome dela.
      { name: 'TV', agentSlug: devices.agents[0].slug, memberIds: [GUEST_ID] },
    ]);
  });

  test('sem ninguém marcado a TV é só do dono', async ({ page }) => {
    identity.loggedIn = true;
    identity.stepUpValid = true;
    devices.openCodes.add('BCDF2345');

    await page.goto('/ajustes/dispositivos?codigo=bcdf2345');
    const sheet = page.getByRole('dialog', { name: 'Conectar Computador' });
    await sheet.getByRole('button', { name: 'Aprovar' }).click();
    await expect(page.getByText('Computador PC de casa conectado.')).toBeVisible();

    expect(devices.tvs).toEqual([{ name: 'TV', agentSlug: devices.agents[0].slug, memberIds: [] }]);
  });
});
