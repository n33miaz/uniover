import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import { type IdentityMock, OWNER, mockIdentityApi } from '../auth/identity-mock';
import { expect, expectNoHorizontalScroll, screenshot, test } from '../fixtures';
import { settle } from '../screens/screen-helpers';
import type { ConnectHub } from './connect-mock';
import { mockDevicesApi } from './devices-mock';

const WINDOWS_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';
const QR = '/ajustes/dispositivos?codigo=BCDF-2345';
const PROGRAM = `#pc=47831.${'s'.repeat(32)}`;
/** O alvo: cada tela muda menos de 2 s depois de o computador entrar. */
const TARGET_MS = 2_000;

test.use({ serviceWorkers: 'block' });

let identity: IdentityMock;
let hub: ConnectHub;
let pc: Page;

/** O contexto do teste é o celular; o PC é outro navegador, com a própria sessão e a mesma API. */
test.beforeEach(async ({ context, browser, baseURL }) => {
  identity = await mockIdentityApi(context);
  hub = (await mockDevicesApi(context, identity)).connect;
  hub.nearby = true;
  const other = await browser.newContext({
    baseURL,
    userAgent: WINDOWS_UA,
    serviceWorkers: 'block',
    viewport: { width: 1366, height: 768 },
    locale: 'pt-BR',
  });
  const onPc = await mockIdentityApi(other);
  onPc.loggedIn = true;
  await mockDevicesApi(other, onPc, hub);
  pc = await other.newPage();
});

test.afterEach(() => pc.context().close());

async function installing(): Promise<void> {
  await pc.goto('/conectar');
  await pc.getByRole('button', { name: 'Já Tenho o Arquivo' }).click();
  await pc.getByRole('button', { name: 'Já Abri' }).click();
  await expect(pc.getByRole('heading', { level: 1, name: 'Instale o UniOver' })).toBeVisible();
  await expect.poll(() => hub.sessions.size).toBe(1);
}

const connectedOnPc = (name: string) =>
  expect(pc.getByRole('heading', { level: 1, name: `${name} Está Conectado` })).toBeVisible({
    timeout: TARGET_MS,
  });

test('uma leitura no celular conecta, sem confirmação, e as duas telas mudam juntas', async ({
  page,
}, info) => {
  identity.loggedIn = true;
  hub.codes.set('BCDF2345', 'PC da Sala');
  await installing();

  await page.goto(QR);
  await expect(page.getByText('PC da Sala conectado')).toBeVisible();
  const phoneMs = Date.now() - hub.connectedAt;
  await connectedOnPc('PC da Sala');
  const pcMs = Date.now() - hub.connectedAt;
  info.annotations.push({ type: 'tempo', description: `celular ${phoneMs} ms, PC ${pcMs} ms` });
  expect(Math.max(phoneMs, pcMs)).toBeLessThan(TARGET_MS);

  // Uma chamada, nenhuma folha, nenhuma passkey e nenhum botão de reconhecer o computador.
  expect(hub.calls).toEqual(['connect']);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(pc.getByRole('button', { name: 'É Este Computador' })).toHaveCount(0);

  const undo = page.getByRole('button', { name: 'Desfazer' });
  expect((await undo.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await expectNoHorizontalScroll(page);
  await settle(page);
  await screenshot(page, info.outputPath('celular-conectado.png'));
  const { violations } = await new AxeBuilder({ page }).analyze();
  expect(violations.filter((v) => v.impact === 'serious' || v.impact === 'critical')).toEqual([]);
  await undo.click();
  await expect(page.getByText('PC da Sala foi desconectado.')).toBeVisible();
  expect(hub.undone).toEqual(['pc-PC da Sala']);
});

test('celular sem conta: entra e continua, sem ler o QR de novo', async ({ page }) => {
  hub.codes.set('BCDF2345', 'PC da Sala');
  await installing();

  await page.goto(QR);
  await expect(page).toHaveURL(/\/entrar\?next=/);
  await page.getByLabel('E-mail').fill(OWNER.email);
  await page.getByLabel('Senha', { exact: true }).fill(OWNER.password);
  await page.getByRole('button', { name: 'Entrar', exact: true }).click();

  await expect(page.getByText('PC da Sala conectado')).toBeVisible();
  await connectedOnPc('PC da Sala');
  expect(hub.calls).toEqual(['connect']);
});

test('código de um computador de outro lugar nunca conecta sozinho', async ({ page }) => {
  identity.loggedIn = true;
  hub.nearby = false;
  hub.codes.set('BCDF2345', 'PC de Outro');

  await page.goto(QR);

  await expect(page.getByRole('dialog', { name: 'Conectar Computador' })).toBeVisible();
  await expect(page.getByText('PC de Outro conectado')).toHaveCount(0);
  expect(hub.codes.has('BCDF2345')).toBe(true);
});

test('com a página aberta no PC nem o QR é preciso: o programa recebe a conta', async () => {
  await installing();
  // O programa do PC: gasta o bilhete que a página lhe entrega e devolve o navegador.
  const received: URL[] = [];
  // It answers last, once the PC page has already changed: the order in which leaving its page too early collides.
  let answer!: () => void;
  const mayAnswer = new Promise<void>((resolve) => (answer = resolve));
  await pc.context().route('http://127.0.0.1:47831/**', async (route) => {
    const url = new URL(route.request().url());
    received.push(url);
    hub.link(hub.tickets.get(url.searchParams.get('ticket')!)!, { id: 'pc-1', name: 'PC da Sala' });
    await mayAnswer;
    return route.fulfill({ contentType: 'text/html', body: '<p>ok</p>' });
  });
  const opened = await pc.context().newPage();

  await opened.goto(`/conectar${PROGRAM}`);

  await expect.poll(() => received.length).toBe(1);
  expect(received[0].searchParams.get('state')).toBe('s'.repeat(32));
  await connectedOnPc('PC da Sala');
  const answered = opened.waitForResponse('http://127.0.0.1:47831/**');
  answer();
  await answered;
  await expect(opened.getByText('ok', { exact: true })).toBeVisible();
  await opened.goto('/conectar');
  await expect(
    opened.getByRole('heading', { level: 1, name: 'PC da Sala Está Conectado' }),
  ).toBeVisible();
  expect(hub.calls).toEqual([]);
  expect(hub.sessions.size).toBe(1);
});

test('página recarregada no meio e rede que cai e volta: segue a mesma instalação', async ({
  page,
}) => {
  identity.loggedIn = true;
  hub.codes.set('BCDF2345', 'PC da Sala');
  await installing();
  await pc.reload();
  await expect(pc.getByRole('heading', { level: 1, name: 'Instale o UniOver' })).toBeVisible();
  await pc.context().setOffline(true);
  await pc.context().setOffline(false);

  await page.goto(QR);

  await expect(page.getByText('PC da Sala conectado')).toBeVisible();
  await expect(
    pc.getByRole('heading', { level: 1, name: 'PC da Sala Está Conectado' }),
  ).toBeVisible({ timeout: 10_000 });
  expect(hub.sessions.size).toBe(1);
});
