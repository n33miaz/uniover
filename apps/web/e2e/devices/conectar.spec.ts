import AxeBuilder from '@axe-core/playwright';
import type { Locator, Page } from '@playwright/test';
import { GUEST, IdentityMock, mockIdentityApi } from '../auth/identity-mock';
import { expect, expectNoHorizontalScroll, screenshot, test } from '../fixtures';
import { settle } from '../screens/screen-helpers';
import { DevicesMock, mockDevicesApi, storedAgent, storedUpdate } from './devices-mock';
import { INSTALLER, clickInstallerLink, mockMissingInstaller } from './installer-mock';

const WINDOWS_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';
const GUEST_ID = '00000000-0000-4000-8000-000000000051';
const EDGE_UA = `${WINDOWS_UA} Edg/130.0.0.0`;
const IPHONE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
const MAC_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';

// A API é simulada pelas rotas do Playwright, que não enxergam o que passa pelo service worker.
test.use({ serviceWorkers: 'block' });

let identity: IdentityMock;
let devices: DevicesMock;

test.beforeEach(async ({ context }) => {
  identity = await mockIdentityApi(context);
  devices = await mockDevicesApi(context, identity);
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
  test.beforeEach(() => {
    identity.loggedIn = true;
  });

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

    test('com a conta aberta: baixa o arquivo oferecido, mostra os passos e, ao baixar, a ajuda dos avisos', async ({
      page,
    }, info) => {
      await page.goto('/conectar');
      await expect(page).toHaveURL(/\/conectar$/);
      await expect(
        page.getByRole('heading', { level: 1, name: 'Instale no Seu PC' }),
      ).toBeVisible();
      await expect(page.getByText('pelo celular.')).toHaveCount(0);

      const link = page.getByRole('link', { name: 'Baixar para Windows' });
      await expect(link).toHaveAttribute('href', INSTALLER.url);
      await expect(link).toHaveAttribute('download', 'uniover.exe');
      expect((await link.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      await expect(page.locator('.file')).toHaveText('uniover.exe · Windows 10 ou 11');

      // Uma só ação principal na tela, e só o primeiro passo.
      await expect(page.getByText('Passo 1 de 6 · Abrir a Página')).toBeVisible();
      await expect(page.locator('.ui-btn.primary')).toHaveCount(1);
      await expect(page.locator('.others button')).toHaveText(['Mac', 'Linux']);

      // O que será instalado e como conferir o arquivo ficam recolhidos e abrem com um toque.
      const installed = page.locator('details.more', { hasText: 'O Que Será Instalado' });
      await expect(installed.getByText('Aplicativos instalados')).toBeHidden();
      await installed.locator('summary').click();
      await expect(installed.getByText('Aplicativos instalados')).toBeVisible();
      expect((await installed.locator('summary').boundingBox())!.height).toBeGreaterThanOrEqual(44);
      const check = page.locator('details.more', { hasText: 'Conferir o Arquivo' });
      await check.locator('summary').click();
      await expect(check.getByText(INSTALLER.sha256)).toBeVisible();

      // O bloco fica centrado na janela.
      const card = (await page.locator('app-auth-layout .card').boundingBox())!;
      const width = page.viewportSize()!.width;
      expect(Math.abs(card.x - (width - card.x - card.width))).toBeLessThanOrEqual(2);

      // Abrir a página não começa instalação nenhuma.
      expect(devices.connect.sessions.size).toBe(0);
      await expectNoHorizontalScroll(page);
      await settle(page);
      await screenshot(page, info.outputPath('conectar-windows.png'));
      const { violations } = await new AxeBuilder({ page }).analyze();
      expect(seriousViolations(violations)).toEqual([]);

      // Antes do clique, só o aviso do Windows; o do navegador vem com o download.
      await expect(page.locator('app-download-help summary')).toHaveText(['Se o Windows Avisar']);
      await clickInstallerLink(link);
      await expect(page.getByText('Passo 2 de 6 · Baixar')).toBeVisible();
      await expect(page.getByText('Download iniciado.')).toBeVisible();
      await page.getByText('O Chrome Avisou?').click();
      await expect(page.getByText('Confirme em Manter mesmo assim.')).toBeVisible();
      await settle(page);
      await expectNoHorizontalScroll(page);
      const after = await new AxeBuilder({ page }).analyze();
      expect(seriousViolations(after.violations)).toEqual([]);

      // Os passos seguintes avançam pelo botão, e recarregar volta ao mesmo passo.
      await page.getByRole('button', { name: 'Já Baixou' }).click();
      await expect(page.getByRole('heading', { level: 1, name: 'Abra o Arquivo' })).toBeFocused();
      await page.getByRole('button', { name: 'Já Abri' }).click();
      await page.reload();
      await expect(page.getByText('Passo 4 de 6 · Instalar')).toBeVisible();
      await page.getByRole('button', { name: 'Ele Pediu o QR' }).click();
      await expect(page.getByRole('button', { name: 'Aprovar com o Código' })).toBeVisible();
      expect(devices.connect.sessions.size).toBe(1);
    });

    test('sem a descrição do instalador, oferece o conector do próprio site', async ({
      page,
      context,
    }) => {
      await mockMissingInstaller(context);
      await page.goto('/conectar');
      const link = page.getByRole('link', { name: 'Baixar para Windows' });
      await expect(link).toHaveAttribute('href', '/conectar/conectar-uniover.cmd');
      await expect(page.locator('.file')).toHaveText('conectar-uniover.cmd · Windows 10 ou 11');
      const check = page.locator('details.more', { hasText: 'Conferir o Arquivo' });
      await check.locator('summary').click();
      await expect(check.getByText('Bloco de Notas')).toBeVisible();
      const [download] = await Promise.all([page.waitForEvent('download'), link.click()]);
      expect(download.suggestedFilename()).toBe('conectar-uniover.cmd');
    });

    test('sem login pede a conta antes do download e volta aqui', async ({ page }) => {
      identity.loggedIn = false;
      await page.goto('/conectar');
      const login = page.getByRole('link', { name: 'Entrar para Baixar' });
      await expect(login).toHaveAttribute('href', '/entrar?next=%2Fconectar');
      await expect(page.getByRole('link', { name: 'Baixar para Windows' })).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Já Tenho o Arquivo' })).toHaveCount(0);
      await expect(page.getByText('Você entrou como')).toHaveCount(0);

      await login.click();
      await expect(page).toHaveURL(/\/entrar\?next=%2Fconectar$/);
    });

    test('logado mostra quem é e vira "conectado" quando o computador desta página entra', async ({
      page,
    }, info) => {
      identity.loggedIn = true;
      await page.goto('/conectar');
      await expect(page.getByRole('link', { name: 'Baixar para Windows' })).toBeVisible();
      await expect(page.locator('app-shell')).toHaveCount(0);
      await expect(page.getByText(`Você entrou como ${identity.owner.displayName}.`)).toBeVisible();
      await expect(page.getByRole('link', { name: 'Entrar' })).toHaveCount(0);
      // O aviso sai da vista sozinho e continua para o leitor de tela.
      await expect(page.locator('.who p')).toHaveClass(/ui-visually-hidden/, { timeout: 8_000 });

      await page.getByRole('button', { name: 'Já Tenho o Arquivo' }).click();
      await page.getByRole('button', { name: 'Já Abri' }).click();
      await expect.poll(() => devices.connect.sessions.size).toBe(1);
      devices.connect.link('install-1', { id: 'pc-1', name: 'Computador da Sala' });
      await expect(
        page.getByRole('heading', { level: 1, name: 'Computador da Sala Está Conectado' }),
      ).toBeFocused();
      await expect(page.getByText('Passo 6 de 6 · Pronto')).toBeVisible();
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

  test.describe('aprovar na própria página', () => {
    test.use({ userAgent: WINDOWS_UA });

    test('com o código do PC, conecta aquele computador', async ({ page }) => {
      identity.loggedIn = true;
      identity.stepUpValid = true;
      devices.openCodes.add('BCDF2345');
      await page.goto('/conectar');
      await page.getByRole('button', { name: 'Já Tenho o Arquivo' }).click();
      await page.getByRole('button', { name: 'Já Abri' }).click();
      await page.getByRole('button', { name: 'Ele Pediu o QR' }).click();
      await page.getByRole('button', { name: 'Aprovar com o Código' }).click();
      const sheet = page.getByRole('dialog', { name: 'Conectar Computador' });
      await expect(sheet.getByRole('button', { name: 'Aprovar' })).toBeDisabled();
      await sheet.getByLabel('Código do computador').fill('bcdf2345');
      await sheet.getByRole('button', { name: 'Aprovar' }).click();
      await expect(
        page.getByRole('heading', { level: 1, name: 'PC de casa Está Conectado' }),
      ).toBeVisible({ timeout: 15_000 });
    });
  });

  test.describe('com movimento reduzido', () => {
    test.use({ userAgent: WINDOWS_UA });

    test('a troca de passo não anima nada', async ({ page }) => {
      identity.loggedIn = true;
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.goto('/conectar');
      await page.getByRole('button', { name: 'Já Tenho o Arquivo' }).click();
      await expect(page.getByRole('heading', { level: 1, name: 'Abra o Arquivo' })).toBeVisible();
      expect(
        await page.evaluate(
          () =>
            getComputedStyle(document.querySelector('.phase')!).animationName +
            getComputedStyle(document.querySelector('app-connect-progress i')!).transitionDuration,
        ),
      ).toBe('none0s');
    });

    test('voltar ao primeiro passo não anima o título nem o download', async ({ page }) => {
      identity.loggedIn = true;
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.goto('/conectar');
      await page.getByRole('button', { name: 'Já Tenho o Arquivo' }).click();
      await page.getByRole('button', { name: 'Voltar' }).click();
      await page.getByRole('button', { name: 'Voltar' }).click();
      await expect(page.getByRole('link', { name: 'Baixar para Windows' })).toBeVisible();
      expect(
        await page.evaluate(() =>
          ['h1', '.download', '.others'].map(
            (selector) => getComputedStyle(document.querySelector(selector)!).animationName,
          ),
        ),
      ).toEqual(['none', 'none', 'none']);
    });
  });

  test.describe('no Windows com o Edge', () => {
    test.use({ userAgent: EDGE_UA });

    // Só a ajuda importa aqui. O WebKit cancela as imagens pedidas enquanto o pedido do arquivo ainda está aberto.
    async function openEdgeHelp(page: Page, file: string) {
      identity.loggedIn = true;
      await page.goto('/conectar');
      await page.evaluate(() =>
        document.addEventListener('click', (event) => {
          if ((event.target as Element).closest('a.download')) event.preventDefault();
        }),
      );
      const link = page.getByRole('link', { name: 'Baixar para Windows' });
      // Até a descrição do instalador chegar, o link ainda é o do conector.
      await expect(link).toHaveAttribute('download', file);
      await link.click();
      const help = page.locator('app-download-help');
      await help.getByText('O Edge Avisou?').click();
      return help;
    }

    async function expectInsideCard(page: Page, picture: Locator) {
      await picture.scrollIntoViewIfNeeded();
      const card = (await page.locator('app-auth-layout .card').boundingBox())!;
      const box = (await picture.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(card.x);
      expect(box.x + box.width).toBeLessThanOrEqual(card.x + card.width);
    }

    test('a ajuda desenha o menu e a confirmação do programa e eles cabem no cartão', async ({
      page,
    }, info) => {
      const help = await openEdgeHelp(page, INSTALLER.file);
      const steps = help.getByRole('listitem');
      await expect(steps).toHaveText([
        /clique em ••• e depois em Manter\./,
        /Manter mesmo assim\./,
      ]);

      for (const [index, buttons] of [
        ['•••', 'Manter'],
        ['Excluir ⌄', 'Manter mesmo assim'],
      ].entries()) {
        const drawing = steps.nth(index).locator('.drawing');
        await expect(drawing).toBeVisible();
        // O desenho só mostra onde: quem usa leitor de tela fica com o texto do passo ao lado.
        await expect(drawing).toHaveAttribute('aria-hidden', 'true');
        await expect(steps.nth(index).locator('.text')).toBeVisible();
        await expect(drawing.locator('.name')).toHaveText(INSTALLER.file);
        await expect(drawing.locator('.key')).toHaveText(buttons[0]);
        await expect(drawing.locator('.pick')).toHaveText(buttons[1]);
        await expectInsideCard(page, drawing);
        expect(
          await drawing.evaluate((root) => {
            const outer = root.getBoundingClientRect();
            return [...root.querySelectorAll('*')].every((part) => {
              const inner = part.getBoundingClientRect();
              return inner.left >= outer.left && inner.right <= outer.right;
            });
          }),
        ).toBe(true);
      }
      await expectNoHorizontalScroll(page);
      await settle(page);
      await screenshot(page, info.outputPath('conectar-edge-help.png'));
    });

    test('com o conector, a ajuda mostra a captura real do aviso e ela cabe no cartão', async ({
      page,
      context,
    }) => {
      await mockMissingInstaller(context);
      const help = await openEdgeHelp(page, 'conectar-uniover.cmd');
      await expect(help.locator('.drawing')).toHaveCount(0);
      const shot = help.getByRole('img', { name: 'Captura real do aviso' });
      await shot.scrollIntoViewIfNeeded();
      await expect
        .poll(() => shot.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth))
        .toBe(360);
      await expectInsideCard(page, shot);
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

  test('vê o botão de baixar o conector em Dispositivos e aprova só o próprio PC', async ({
    page,
  }, info) => {
    seedGuest(['module:tv', 'tv:control']);
    await page.goto('/ajustes');
    await page.getByRole('link', { name: /^Dispositivos/ }).click();
    await expect(page).toHaveURL(/\/ajustes\/dispositivos$/);

    await expect(page.getByRole('button', { name: 'Aprovar Este Computador' })).toBeVisible();
    await expect(page.getByText('Peça ao administrador para aprovar.')).toHaveCount(0);
    const link = page.getByRole('link', { name: 'Baixar Programa' });
    await expect(link).toHaveAttribute('href', INSTALLER.url);
    await expect(link).toHaveAttribute('download', INSTALLER.file);
    // Uma ação principal e um texto só para a lista vazia.
    await expect(page.locator('.devices .ui-btn.primary')).toHaveText(['Aprovar Este Computador']);
    await expect(page.locator('.devices .empty')).toHaveCount(1);
    await expect(page.getByRole('button', { name: 'Conectar Computador' })).toHaveCount(0);
    // Só a lista dos próprios PCs: nada sobre destravar.
    await expect
      .poll(() => devices.requests.map((r) => `${r.method} ${r.path}`))
      .toEqual(['GET /agents/own']);
    await expectNoHorizontalScroll(page);
    await settle(page);
    await screenshot(page, info.outputPath('guest-download.png'));
  });

  test('sem a TV nem o controle do PC aprova o próprio PC e tem a linha em Configurações', async ({
    page,
  }) => {
    seedGuest(['module:training']);
    await page.goto('/ajustes/dispositivos');
    await expect(page.getByText('Peça ao administrador para aprovar.')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Aprovar Este Computador' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Baixar Programa' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Conectar Computador' })).toHaveCount(0);
    // Só a lista dos próprios PCs: nada sobre destravar.
    await expect
      .poll(() => devices.requests.map((r) => `${r.method} ${r.path}`))
      .toEqual(['GET /agents/own']);
    await page.goto('/ajustes');
    await expect(page.getByRole('link', { name: /^Dispositivos/ })).toBeVisible();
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
    // Nada de escolher pessoas: a TV é só dele. A única chave é a de "este PC não controla TV".
    await expect(sheet.getByRole('switch')).toHaveCount(1);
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

  test('sem a TV não pergunta o nome dela e conecta só o computador', async ({ page }) => {
    seedGuest(['module:pc']);
    devices.openCodes.add('BCDF2345');

    await page.goto('/ajustes/dispositivos?codigo=bcdf2345');
    const sheet = page.getByRole('dialog', { name: 'Aprovar Este Computador' });
    await expect(sheet).toBeVisible();
    await expect(sheet.getByLabel('Como Chamar Esta TV?')).toHaveCount(0);
    await expect(sheet.getByRole('button', { name: 'Não fui eu' })).toBeVisible();
    await sheet.getByLabel('Sua senha').fill(GUEST.password);
    await expectNoHorizontalScroll(page);
    await sheet.getByRole('button', { name: 'Aprovar' }).click();

    await expect(
      page.getByText('Computador conectado. Ele já aparece na lista de computadores.'),
    ).toBeVisible();
    const approve = devices.requests.find((r) => r.path === '/pairing/approve-own')!;
    expect(approve.body).toEqual({
      userCode: 'BCDF2345',
      name: null,
      tvName: null,
      createTv: false,
    });
    expect(devices.tvs).toEqual([]);
  });

  test('a folha de aprovar este computador fecha ao tocar no fundo', async ({ page }) => {
    seedGuest(['module:tv']);
    devices.openCodes.add('BCDF2345');

    await page.goto('/ajustes/dispositivos?codigo=bcdf2345');
    const sheet = page.getByRole('dialog', { name: 'Aprovar Este Computador' });
    await expect(sheet).toBeVisible();
    await page.mouse.click(5, 5);
    await expect(sheet).toHaveCount(0);
    // Só a lista dos próprios PCs: nada sobre destravar.
    await expect
      .poll(() => devices.requests.map((r) => `${r.method} ${r.path}`))
      .toEqual(['GET /agents/own']);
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
    // Só a lista dos próprios PCs: nada sobre destravar.
    await expect
      .poll(() => devices.requests.map((r) => `${r.method} ${r.path}`))
      .toEqual(['GET /agents/own']);
  });
});

test.describe('convidado com o controle do PC', () => {
  test('vê os próprios computadores e tira o acesso de um deles', async ({ page }, info) => {
    seedGuest(['module:pc']);
    devices.agents.push(
      storedAgent({ name: 'PC de casa' }),
      storedAgent({
        id: '00000000-0000-4000-8000-000000000002',
        slug: 'agent:notebook',
        name: 'Notebook',
        connected: false,
        update: storedUpdate({ state: 'pending' }),
      }),
    );

    await page.goto('/ajustes/dispositivos');
    const items = page.locator('app-own-pcs .item');
    await expect(items.locator('.name')).toHaveText(['PC de casa', 'Notebook']);
    await expect(items.nth(0)).toContainText('Conectado agora');
    await expect(items.nth(1)).toContainText('Sem contato desde');
    await expect(items.nth(1)).toContainText('Atualização pendente');

    await page.getByRole('button', { name: 'Tirar o acesso de Notebook' }).click();
    const confirm = page.getByRole('group', { name: /^Tirar o acesso de Notebook\?/ });
    await expect(confirm).toBeVisible();
    await expectNoHorizontalScroll(page);
    await settle(page);
    await screenshot(page, info.outputPath('own-pcs.png'));
    const { violations } = await new AxeBuilder({ page }).analyze();
    expect(seriousViolations(violations)).toEqual([]);

    await confirm.getByRole('button', { name: 'Tirar o Acesso' }).click();
    await expect(page.getByText('Acesso do computador removido.')).toBeVisible();
    await expect(items.locator('.name')).toHaveText(['PC de casa']);

    const sent = devices.requests.map((r) => `${r.method} ${r.path}`);
    expect(sent).toContain('POST /agents/00000000-0000-4000-8000-000000000002/revoke-own');
    expect(sent).not.toContain('GET /agents');
  });

  test('renomeia um computador no lugar, pelo teclado', async ({ page }, info) => {
    seedGuest(['module:pc']);
    devices.agents.push(storedAgent({ name: 'PC de casa' }));

    await page.goto('/ajustes/dispositivos');
    const names = page.locator('app-own-pcs .item .name');
    await page.getByRole('button', { name: 'Renomear PC de casa' }).press('Enter');
    const field = page.getByRole('textbox', { name: 'Novo nome de PC de casa' });
    await expect(field).toBeFocused();
    await field.fill('PC da sala');
    await expectNoHorizontalScroll(page);
    await settle(page);
    await screenshot(page, info.outputPath('own-pc-rename.png'));
    const { violations } = await new AxeBuilder({ page }).analyze();
    expect(seriousViolations(violations)).toEqual([]);

    await field.press('Enter');
    await expect(page.getByText('Nome do computador alterado.')).toBeVisible();
    await expect(names).toHaveText(['PC da sala']);
    await expect(page.getByRole('button', { name: 'Renomear PC da sala' })).toBeFocused();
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
