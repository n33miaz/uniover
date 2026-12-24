import { join } from 'node:path';
import { BrowserContext, Page, Route, TestInfo } from '@playwright/test';
import { IdentityMock, OWNER, mockIdentityApi } from '../auth/identity-mock';
import { expect, expectNoHorizontalScroll, screenshot, test } from '../fixtures';
import { expectNoA11yViolations, settle, smallTargets } from '../screens/screen-helpers';

// A API é simulada pelas rotas do Playwright, que não enxergam o que passa pelo service worker.
test.use({ serviceWorkers: 'block' });

/** Onde vão os prints (quem roda o teste aponta uma pasta); sem a variável, ficam em `test-results`. */
const SHOTS = process.env['TOTP_SHOTS'] ?? 'test-results';

/** O autenticador da conta no servidor simulado. */
interface TotpMock {
  active: boolean;
  codes: string[];
  /** O código que o aplicativo mostra agora. */
  appCode: string;
  readonly calls: string[];
}

let sets = 0;
/** Dez códigos no formato dos da API: 32 caracteres. */
const newSet = () => {
  sets++;
  return Array.from({ length: 10 }, (_, i) => `conjunto${sets}codigo${i}`.padEnd(32, 'x'));
};

const json = (route: Route, status: number, body: unknown) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
const problem = (route: Route, status: number, type: string) =>
  route.fulfill({
    status,
    contentType: 'application/problem+json',
    body: JSON.stringify({ type: `https://uniover.app/problems/${type}`, title: type, status }),
  });

async function mockTotp(context: BrowserContext, identity: IdentityMock): Promise<TotpMock> {
  const mock: TotpMock = { active: true, codes: newSet(), appCode: '123456', calls: [] };
  await context.route('**/api/v1/identity/me/totp**', async (route) => {
    const request = route.request();
    const bearer = request.headers()['authorization']?.replace(/^Bearer /, '') ?? '';
    if (!identity.issuedTokens.includes(bearer)) return problem(route, 401, 'unauthenticated');
    const path = new URL(request.url()).pathname.replace('/api/v1/identity/me/totp', '');
    if (request.method() === 'GET') {
      return json(route, 200, {
        available: true,
        active: mock.active,
        recoveryCodesRemaining: mock.active ? mock.codes.length : 0,
      });
    }

    mock.calls.push(path);
    const body = request.postDataJSON() as Record<string, string | undefined>;
    if (path === '/confirm') {
      if (body['code'] !== mock.appCode) return problem(route, 400, 'validation-failed');
      mock.active = true;
      mock.codes = newSet();
      return json(route, 200, { recoveryCodes: mock.codes });
    }
    if (body['password'] !== OWNER.password) return problem(route, 403, 'invalid-password');
    if (path === '/start') {
      if (mock.active) return problem(route, 409, 'conflict');
      return json(route, 200, {
        provisioningUri: 'otpauth://totp/UniOver:dono?secret=JBSWY3DPEHPK3PXP&issuer=UniOver',
        expiresAt: new Date(Date.now() + 600_000).toISOString(),
      });
    }
    if (!mock.active) return problem(route, 409, 'conflict');
    const known =
      body['totpCode'] === mock.appCode || mock.codes.includes(body['recoveryCode'] ?? '');
    if (!known) return problem(route, 403, 'invalid-second-factor');
    if (path === '/disable') {
      mock.active = false;
      mock.codes = [];
      return route.fulfill({ status: 204 });
    }
    mock.codes = newSet();
    return json(route, 200, { recoveryCodes: mock.codes });
  });
  return mock;
}

let totp: TotpMock;

test.beforeEach(async ({ context }) => {
  const identity = await mockIdentityApi(context);
  identity.loggedIn = true;
  // Depois do mock da conta: a rota registrada por último vence.
  totp = await mockTotp(context, identity);
});

const section = (page: Page) => page.locator('app-totp-section');

async function open(page: Page, scheme: 'light' | 'dark', width: number) {
  await page.setViewportSize({ width, height: 664 });
  await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
  await page.goto('/ajustes/seguranca');
  await expect(section(page).getByRole('button', { name: 'Trocar de Celular' })).toBeVisible();
}

/** O roteiro de todo passo: sem rolagem de lado, print, alvos de 44 px e o axe sem nenhuma violação. */
async function check(page: Page, info: TestInfo, name: string) {
  await settle(page);
  await expectNoHorizontalScroll(page);
  await section(page).scrollIntoViewIfNeeded();
  await screenshot(page, join(SHOTS, `totp-${name}-${info.project.name}.png`), { fullPage: true });
  expect(await smallTargets(page)).toEqual([]);
  await expectNoA11yViolations(page);
}

const PASSWORD = 'Senha atual';
const CODE = 'Código do aplicativo ou de recuperação';

for (const width of [390, 320]) {
  for (const scheme of ['light', 'dark'] as const) {
    test(`troca de celular do começo ao fim, ${width} px, ${scheme}`, async ({ page }, info) => {
      const at = `${width}-${scheme}`;
      const panel = section(page);
      totp.codes = totp.codes.slice(0, 3);
      await open(page, scheme, width);
      await expect(
        panel.getByText('Restam poucos códigos de recuperação. Gere novos.'),
      ).toBeVisible();
      await check(page, info, `1-ativo-${at}`);

      await panel.getByRole('button', { name: 'Trocar de Celular' }).click();
      await expect(panel.getByLabel(PASSWORD)).toBeFocused();
      await expect(panel.getByText('Em seguida, você lê um QR com o celular novo.')).toBeVisible();
      await panel.getByLabel(PASSWORD).fill(OWNER.password);
      await panel.getByLabel(CODE).fill('000000');
      await panel.getByRole('button', { name: 'Desligar e Ler o QR' }).click();
      await expect(panel.getByRole('alert')).toHaveText(
        'Código inválido ou já usado. Digite outro.',
      );
      await expect(panel.getByLabel(CODE)).toBeFocused();
      await check(page, info, `2-formulario-${at}`);

      await panel.getByLabel(CODE).fill(totp.codes[0]);
      await panel.getByRole('button', { name: 'Desligar e Ler o QR' }).click();
      await expect(panel.getByText('O celular antigo foi desligado.')).toBeVisible();
      await expect(panel.locator('app-qr-code')).toBeVisible();
      await check(page, info, `3-qr-${at}`);

      totp.appCode = '654321';
      await panel.getByLabel('Código do aplicativo').fill('654321');
      await panel.getByRole('button', { name: 'Ativar' }).click();
      await expect(panel.locator('.recovery-code')).toHaveCount(10);
      const cut = await panel
        .locator('.recovery-code')
        .evaluateAll((all) => all.filter((input) => input.scrollWidth > input.clientWidth).length);
      expect(cut, 'códigos cortados').toBe(0);
      await check(page, info, `4-codigos-${at}`);

      await panel.getByRole('button', { name: 'Já Guardei os Códigos' }).click();
      await expect(panel.getByText('Restam 10 códigos de recuperação.')).toBeVisible();
      expect(totp.calls).toEqual(['/disable', '/disable', '/start', '/confirm']);
    });
  }
}

test('gerar novos códigos mostra o conjunto novo uma vez, e cancelar devolve o foco', async ({
  page,
}) => {
  const panel = section(page);
  await open(page, 'light', 390);
  const opener = panel.getByRole('button', { name: 'Gerar Novos Códigos' });
  await opener.click();
  await panel.getByRole('button', { name: 'Cancelar' }).click();
  await expect(opener).toBeFocused();

  await opener.click();
  await panel.getByLabel(PASSWORD).fill(OWNER.password);
  await panel.getByLabel(CODE).fill('123456');
  await panel.getByRole('button', { name: 'Trocar os Códigos' }).click();
  await expect(panel.locator('.recovery-code').first()).toHaveValue(totp.codes[0]);
  await panel.getByRole('button', { name: 'Já Guardei os Códigos' }).click();
  await expect(panel.locator('.recovery-code')).toHaveCount(0);
});

test('desativar deixa a conta só com a senha e oferece ativar de novo', async ({ page }) => {
  const panel = section(page);
  await open(page, 'light', 390);
  await panel.getByRole('button', { name: 'Desativar' }).click();
  await panel.getByLabel(PASSWORD).fill(OWNER.password);
  await panel.getByLabel(CODE).fill('123456');
  await panel.getByRole('button', { name: 'Desativar Agora' }).click();
  await expect(panel.getByRole('status')).toHaveText(
    'Autenticador desativado. A conta agora entra só com a senha.',
  );
  await expect(panel.getByRole('button', { name: 'Cadastrar Autenticador' })).toBeVisible();
  expect(totp.calls).toEqual(['/disable']);
});
