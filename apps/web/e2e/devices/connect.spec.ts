import AxeBuilder from '@axe-core/playwright';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { GUEST, IdentityMock, OWNER, mockIdentityApi } from '../auth/identity-mock';
import {
  expect,
  expectNoHorizontalScroll,
  screenshot,
  test,
  waitForServiceWorkerControl,
} from '../fixtures';
import { settle } from '../screens/screen-helpers';
import { DevicesMock, mockDevicesApi } from './devices-mock';
import { INSTALLER, clickInstallerLink, mockMissingInstaller } from './installer-mock';

const WINDOWS_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';
const DEEP_LINK = '/ajustes/dispositivos?codigo=bcdf2345';
const CONNECTOR_FILE = resolve(__dirname, '../../public/conectar/conectar-uniover.cmd');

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

test.describe('link do QR do agente', () => {
  test('logado, abre a folha com o código preenchido e tira o código do endereço', async ({
    page,
  }, info) => {
    identity.loggedIn = true;
    identity.stepUpValid = true; // a passkey tem teste próprio em devices.spec.ts
    devices.openCodes.add('BCDF2345');

    await page.goto(DEEP_LINK);
    const sheet = page.getByRole('dialog', { name: 'Conectar Computador' });
    await expect(sheet).toBeVisible();
    await expect(sheet.getByLabel('Código do computador')).toHaveValue('BCDF-2345');
    await expect(sheet.getByRole('button', { name: 'Aprovar' })).toBeEnabled();
    await expect(page).toHaveURL(/\/ajustes\/dispositivos$/);
    await expectNoHorizontalScroll(page);
    await settle(page);
    await screenshot(page, info.outputPath('deep-link.png'));

    await sheet.getByRole('button', { name: 'Aprovar' }).click();
    await expect(page.getByText('Computador PC de casa conectado.')).toBeVisible();
    expect(devices.openCodes.size).toBe(0);
    await expect(page).toHaveURL(/\/ajustes\/dispositivos$/);
  });

  test('deslogado, passa pelo login e volta para a folha com o código', async ({ page }) => {
    identity.stepUpValid = true;
    devices.openCodes.add('BCDF2345');

    await page.goto(DEEP_LINK);
    await expect(page).toHaveURL(/\/entrar\?next=/);
    expect(decodeURIComponent(new URL(page.url()).searchParams.get('next') ?? '')).toBe(DEEP_LINK);

    await page.getByLabel('E-mail').fill(OWNER.email);
    await page.getByLabel('Senha', { exact: true }).fill(OWNER.password);
    await page.getByRole('button', { name: 'Entrar', exact: true }).click();

    const sheet = page.getByRole('dialog', { name: 'Conectar Computador' });
    await expect(sheet).toBeVisible();
    await expect(sheet.getByLabel('Código do computador')).toHaveValue('BCDF-2345');
    await expect(page).toHaveURL(/\/ajustes\/dispositivos$/);
  });

  test('conta sem permissão de dispositivos abre só a folha do próprio PC, sem a do administrador e só lê a lista dos próprios PCs', async ({
    page,
  }, info) => {
    identity.guests.push({
      id: '00000000-0000-4000-8000-000000000051',
      displayName: GUEST.displayName,
      email: GUEST.email,
      password: GUEST.password,
      createdAt: '2026-10-19T15:00:00Z',
      disabledAt: null,
      permissions: ['module:training'],
    });
    identity.role = 'guest';
    identity.loggedIn = true;

    await page.goto(DEEP_LINK);
    const sheet = page.getByRole('dialog', { name: 'Aprovar Este Computador' });
    await expect(sheet).toBeVisible();
    await expect(sheet.getByLabel('Código do computador')).toHaveValue('BCDF-2345');
    await expect(page.getByRole('dialog', { name: 'Conectar Computador' })).toHaveCount(0);
    await expect(page.getByText('Peça ao administrador para aprovar.')).toHaveCount(0);
    await expect(page).toHaveURL(/\/ajustes\/dispositivos$/);
    // Só a lista dos próprios PCs: nada sobre destravar.
    await expect
      .poll(() => devices.requests.map((r) => `${r.method} ${r.path}`))
      .toEqual(['GET /agents/own']);
    await expectNoHorizontalScroll(page);
    await settle(page);
    await screenshot(page, info.outputPath('no-permission.png'));
  });
});

test.describe('conectar este PC', () => {
  test.describe('no Windows', () => {
    test.use({ userAgent: WINDOWS_UA });

    test('abre a folha curta, baixa o instalador e fecha por Esc e pelo fundo', async ({
      page,
    }, info) => {
      identity.loggedIn = true;
      await page.goto('/ajustes/dispositivos');
      await page.getByRole('button', { name: 'Conectar Este PC' }).click();

      const sheet = page.getByRole('dialog', { name: 'Conectar Este PC' });
      await expect(sheet).toBeVisible();
      // A ação principal fica à vista sem rolar a folha, com o nome numa linha só.
      const action = sheet.getByRole('link', { name: 'Baixar para Windows' });
      // O WebKit arredonda a borda em 1/64 px e devolve 0,99994 com o botão inteiro na tela.
      await expect(action).toBeInViewport({ ratio: 0.999 });
      expect((await action.boundingBox())!.height).toBeLessThanOrEqual(48);
      await expect(sheet.getByRole('listitem')).toHaveText([
        'Baixe e abra o arquivo neste PC',
        'Siga a janela do UniOver',
        'Aponte o celular para o QR',
      ]);
      const link = sheet.getByRole('link', { name: 'Baixar para Windows' });
      await expect(link).toHaveAttribute('href', INSTALLER.url);
      await expect(link).toHaveAttribute('download', 'uniover.exe');
      const box = await link.boundingBox();
      expect(box!.height).toBeGreaterThanOrEqual(44);
      await expectNoHorizontalScroll(page);
      await settle(page);
      await screenshot(page, info.outputPath('connect-sheet.png'));
      const { violations } = await new AxeBuilder({ page }).analyze();
      expect(seriousViolations(violations)).toEqual([]);

      await clickInstallerLink(link);
      // Baixar não fecha a folha: os passos seguem na tela.
      await expect(sheet).toBeVisible();

      await page.keyboard.press('Escape');
      await expect(sheet).toHaveCount(0);

      await page.getByRole('button', { name: 'Conectar Este PC' }).click();
      await expect(sheet).toBeVisible();
      await page.mouse.click(5, 5); // no fundo, acima da folha
      await expect(sheet).toHaveCount(0);
    });

    test('a ajuda da folha abre a página já no passo do arquivo, sem outro download', async ({
      page,
    }) => {
      identity.loggedIn = true;
      await page.goto('/ajustes/dispositivos');
      await page.getByRole('button', { name: 'Conectar Este PC' }).click();
      const sheet = page.getByRole('dialog', { name: 'Conectar Este PC' });
      const help = sheet.getByRole('link', { name: 'Se o navegador avisar' });
      await expect(help).toHaveAttribute('href', '/conectar?tenho-arquivo=1');
      await help.click();
      await expect(page.getByRole('heading', { name: 'Abra o Arquivo' })).toBeVisible();
      // A chegada vale uma vez: o endereço fica limpo, e recarregar segue no passo guardado da visita.
      await expect(page).toHaveURL(/\/conectar$/);
      // Quem veio da folha já baixou o arquivo: a página não oferece um segundo download.
      await expect(page.getByRole('link', { name: 'Baixar para Windows' })).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Já Abri' })).toBeVisible();
    });

    test('sem a descrição do instalador, a folha baixa o conector do próprio site', async ({
      page,
      context,
    }) => {
      await mockMissingInstaller(context);
      identity.loggedIn = true;
      await page.goto('/ajustes/dispositivos');
      await page.getByRole('button', { name: 'Conectar Este PC' }).click();
      const sheet = page.getByRole('dialog', { name: 'Conectar Este PC' });
      await expect(sheet.getByRole('listitem').nth(1)).toHaveText('Permita no Windows');
      const link = sheet.getByRole('link', { name: 'Baixar para Windows' });
      await expect(link).toHaveAttribute('href', '/conectar/conectar-uniover.cmd');

      const [download] = await Promise.all([page.waitForEvent('download'), link.click()]);
      expect(download.suggestedFilename()).toBe('conectar-uniover.cmd');
      const bytes = await readFile((await download.path())!, 'utf8');
      // O arquivo baixado é o que está em public/: sem janela de console aberta e sem "pause".
      expect(bytes).toBe(await readFile(CONNECTOR_FILE, 'utf8'));
      expect(bytes).toContain('start "" wscript.exe //B //Nologo');
      expect(bytes).toContain('install-windows.ps1');
      expect(bytes).not.toMatch(/\bpause\b/i);
    });
  });

  test('fora do Windows não oferece o download e explica em uma linha', async ({ page }, info) => {
    identity.loggedIn = true;
    await page.goto('/ajustes/dispositivos');
    await expect(page.getByRole('button', { name: 'Conectar Computador' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Conectar Este PC' })).toHaveCount(0);
    await expect(
      page.getByText('Para conectar um PC, abra esta tela nele (Windows).'),
    ).toBeVisible();
    await expectNoHorizontalScroll(page);
    await settle(page);
    await screenshot(page, info.outputPath('not-windows.png'));
  });

  test.describe('com o service worker ativo', () => {
    test.use({ serviceWorkers: 'allow' });

    test('o download do conector não é sequestrado pela casca do app', async ({ page }) => {
      await page.goto('/entrar');
      await waitForServiceWorkerControl(page);
      const [download] = await Promise.all([
        page.waitForEvent('download'),
        page.evaluate(() => {
          const a = document.createElement('a');
          a.href = '/conectar/conectar-uniover.cmd';
          a.download = 'conectar-uniover.cmd';
          document.body.append(a);
          a.click();
        }),
      ]);
      expect(download.suggestedFilename()).toBe('conectar-uniover.cmd');
      const text = await readFile((await download.path())!, 'utf8');
      expect(text).toContain('@echo off');
      expect(text).not.toContain('<html');
    });

    test('a navegação para o instalador local não recebe a casca guardada', async ({ page }) => {
      await page.goto('/entrar');
      await waitForServiceWorkerControl(page);
      // O .exe só existe na imagem publicada; o que o teste exige é que o worker deixe a navegação
      // seguir para a rede (o 404 do servidor) em vez de devolver a página guardada no cache.
      const response = await page.goto('/conectar/uniover.exe');
      expect(response?.status()).toBe(404);
    });
  });
});
