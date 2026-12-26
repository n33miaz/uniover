import AxeBuilder from '@axe-core/playwright';
import { Browser, BrowserContext, Page } from '@playwright/test';
import { expect, expectNoHorizontalScroll, screenshot, test } from '../fixtures';
import {
  GUEST,
  IdentityMock,
  OWNER,
  QrServerMock,
  mockIdentityApi,
  newQrServer,
} from './identity-mock';

// A API é simulada pelas rotas do Playwright, que não enxergam o que passa pelo service worker.
test.use({ serviceWorkers: 'block' });

const WINDOWS_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';
const IPHONE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
const GUEST_ID = '00000000-0000-4000-8000-000000000051';

function seriousViolations(violations: { id: string; impact?: string | null }[]) {
  return violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => v.id);
}

/** O computador de quem quer entrar: janela larga, mouse, agente do Windows (o bloco do QR só aparece assim). */
const desktop = {
  userAgent: WINDOWS_UA,
  viewport: { width: 1280, height: 800 },
  isMobile: false,
  hasTouch: false,
} as const;

interface Phone {
  readonly context: BrowserContext;
  readonly page: Page;
  readonly identity: IdentityMock;
}

/** O celular da pessoa: outro contexto (outra sessão, outro cookie), com a conta do convidado já logada e o servidor do QR compartilhado. */
async function openPhone(
  browser: Browser,
  qr: QrServerMock,
  loggedIn: boolean,
  role: 'guest' | 'owner' = 'guest',
): Promise<Phone> {
  const context = await browser.newContext({
    userAgent: IPHONE_UA,
    viewport: { width: 390, height: 664 },
    isMobile: true,
    hasTouch: true,
    serviceWorkers: 'block',
  });
  // A dica "Atalho na Tela de Início" abriria sozinha neste agente de iPhone e deixaria a página inerte (ver `fixtures`).
  await context.addInitScript(() => {
    try {
      for (const key of ['', '.tv', '.treino']) {
        localStorage.setItem(`uniover.install-hint.v1${key}`, JSON.stringify({ never: true }));
      }
    } catch {
      // Sem armazenamento a dica também não se lembra de nada.
    }
  });
  const identity = await mockIdentityApi(context, { qr });
  if (role === 'guest') {
    identity.guests.push({
      id: GUEST_ID,
      displayName: GUEST.displayName,
      email: GUEST.email,
      password: GUEST.password,
      createdAt: '2026-10-19T15:00:00Z',
      disabledAt: null,
      permissions: ['module:tv', 'module:training'],
    });
  }
  identity.role = role;
  identity.loggedIn = loggedIn;
  const page = await context.newPage();
  return { context, page, identity };
}

/**
 * Aprovado no celular, o computador mostra a conta e só entra depois de um clique ali: quem está diante dele confere
 * que é a própria conta.
 */
async function confirmOnPc(
  page: Page,
  account: { displayName: string; email: string },
): Promise<void> {
  const button = page.getByRole('button', { name: 'Confirmar Entrada' });
  await expect(button).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText(account.displayName, { exact: true })).toBeVisible();
  await expect(page.getByText(account.email, { exact: true })).toBeVisible();
  await button.click();
}

/** O QR chega sozinho, sem toque: basta a tela de entrar estar aberta e à vista. */
async function openQr(page: Page): Promise<void> {
  await expect(page.getByRole('img', { name: 'QR para entrar pelo celular' })).toBeVisible();
}

test.describe('computador: o QR na tela de entrar', () => {
  test.use(desktop);

  let qr: QrServerMock;
  let pc: IdentityMock;

  test.beforeEach(async ({ context }) => {
    qr = newQrServer();
    pc = await mockIdentityApi(context, { qr });
  });

  test('mostra o QR na tela de entrar, com o texto curto e sem rolagem lateral', async ({
    page,
  }, info) => {
    await page.goto('/entrar?next=%2Fconectar');

    await openQr(page);
    expect(qr.requests).toHaveLength(1);
    const code = page.getByRole('img', { name: 'QR para entrar pelo celular' });
    await expect(code).toBeVisible();
    await expect(code.locator('path')).toHaveAttribute('d', /^M\d+ \d+h\d+v1h-\d+z/);
    // Um só texto sobre o QR; sem botão de abrir, sem "Fechar" e sem "Conectar um PC".
    await expect(page.getByText('Entre com o QR', { exact: true })).toBeVisible();
    await expect(page.getByText('Escaneie com o celular')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Fechar' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Entrar com o Celular' })).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'Conectar um PC' })).toHaveCount(0);
    // O segredo de consulta só existe na memória da página: nunca no desenho, na URL nem no texto.
    const secret = qr.requests[0].secret;
    expect(await page.content()).not.toContain(secret);
    expect(page.url()).not.toContain(secret);
    await expectNoHorizontalScroll(page);

    // O QR é quadrado e tem um tamanho que um celular lê de um monitor.
    const box = (await code.boundingBox())!;
    expect(Math.abs(box.width - box.height)).toBeLessThan(2);
    expect(box.width).toBeGreaterThanOrEqual(160);

    await screenshot(page, info.outputPath('pc-entrar-qr.png'), { fullPage: true });
  });

  test('não tem violação séria de acessibilidade', async ({ page }) => {
    await page.goto('/entrar');
    await openQr(page);

    const results = await new AxeBuilder({ page }).analyze();

    expect(seriousViolations(results.violations)).toEqual([]);
  });

  test('o celular confirma, o computador mostra a conta e entra com um clique, seguindo para o destino', async ({
    page,
    browser,
  }, info) => {
    const phone = await openPhone(browser, qr, true);
    await page.goto('/entrar?next=%2Fconectar');
    await openQr(page);

    const entry = qr.requests[0];
    await phone.page.goto(`/entrar/qr?codigo=${entry.code}`);
    await expect(
      phone.page.getByRole('heading', { level: 1, name: 'Entrar no PC?' }),
    ).toBeVisible();
    await expect(phone.page.getByText('Chrome no Windows')).toBeVisible();
    await expect(phone.page.getByText('Mesma rede', { exact: true })).toBeVisible();
    await expect(phone.page.getByText('Só confirme se você abriu o QR.')).toBeVisible();
    await expectNoHorizontalScroll(phone.page);
    for (const name of ['Confirmar', 'Cancelar']) {
      const box = (await phone.page.getByRole('button', { name, exact: true }).boundingBox())!;
      expect(box.height).toBeGreaterThanOrEqual(44);
    }
    await screenshot(phone.page, info.outputPath('celular-confirmar.png'));

    await phone.page.getByRole('button', { name: 'Confirmar', exact: true }).click();
    await expect(
      phone.page.getByRole('heading', { level: 1, name: 'Computador Liberado' }),
    ).toBeVisible();
    await screenshot(phone.page, info.outputPath('celular-liberado.png'));

    // O computador mostra quem aprovou e ainda não entrou: falta o clique de quem está diante dele.
    await expect(page.getByRole('button', { name: 'Confirmar Entrada' })).toBeVisible({
      timeout: 15_000,
    });
    expect(pc.loggedIn).toBe(false);
    await expect(page).toHaveURL(/\/entrar\?next=/);
    await screenshot(page, info.outputPath('pc-confirmar-conta.png'));
    await confirmOnPc(page, GUEST);

    // Confirmado, recebe a sessão e vai para o destino (sem digitar senha).
    await expect(page).toHaveURL(/\/conectar$/, { timeout: 15_000 });
    expect(pc.loggedIn).toBe(true);
    expect(entry.status).toBe('consumed');
    // Ninguém digitou senha neste computador.
    expect(pc.requests.some((r) => r.path === '/auth/login')).toBe(false);
    await expect(page.getByRole('img', { name: 'QR para entrar pelo celular' })).toHaveCount(0);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await screenshot(page, info.outputPath('pc-logado.png'), { fullPage: true });
    await phone.context.close();
  });

  test('a conta que entrou pelo QR é a do celular, com o papel dela', async ({ page, browser }) => {
    const phone = await openPhone(browser, qr, true, 'guest');
    await page.goto('/entrar');
    await openQr(page);
    await phone.page.goto(`/entrar/qr?codigo=${qr.requests[0].code}`);
    await phone.page.getByRole('button', { name: 'Confirmar', exact: true }).click();

    // Nada muda no computador sem a confirmação de quem está nele, que vê a conta antes.
    await expect(page.getByRole('button', { name: 'Confirmar Entrada' })).toBeVisible({
      timeout: 15_000,
    });
    expect(pc.loggedIn).toBe(false);
    await confirmOnPc(page, GUEST);
    await expect.poll(() => pc.role, { timeout: 15_000 }).toBe('guest');
    await expect.poll(() => pc.loggedIn, { timeout: 15_000 }).toBe(true);
    await phone.context.close();
  });

  test('"Não Sou Eu" no computador não entra e mostra outro QR', async ({ page, browser }) => {
    const phone = await openPhone(browser, qr, true, 'guest');
    await page.goto('/entrar');
    await openQr(page);
    await phone.page.goto(`/entrar/qr?codigo=${qr.requests[0].code}`);
    await phone.page.getByRole('button', { name: 'Confirmar', exact: true }).click();

    await page.getByRole('button', { name: 'Não Sou Eu' }).click({ timeout: 15_000 });
    await expect(page.getByRole('img', { name: 'QR para entrar pelo celular' })).toBeVisible();
    expect(qr.requests).toHaveLength(2);
    expect(pc.loggedIn).toBe(false);
    expect(pc.requests.some((r) => r.path === '/auth/qr/confirm')).toBe(false);
    await phone.context.close();
  });

  test('uma consulta aprovada que chega depois da entrada com senha não troca a conta', async ({
    page,
    browser,
  }) => {
    const phone = await openPhone(browser, qr, true, 'guest');
    await page.goto('/entrar');
    await openQr(page);

    // A próxima consulta fica presa no caminho enquanto a pessoa entra com a própria senha. Ela é presa antes da
    // aprovação: depois dela, uma consulta poderia passar e levar o computador à confirmação, sem mais consultas.
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let held: () => void = () => undefined;
    const caught = new Promise<void>((resolve) => (held = resolve));
    await page.route('**/api/v1/identity/auth/qr/poll', async (route) => {
      held();
      await gate;
      await route.fallback();
    });
    await caught;
    await phone.page.goto(`/entrar/qr?codigo=${qr.requests[0].code}`);
    await phone.page.getByRole('button', { name: 'Confirmar', exact: true }).click();
    await expect(phone.page.getByRole('heading', { name: 'Computador Liberado' })).toBeVisible();
    await page.getByLabel('E-mail').fill(OWNER.email);
    await page.getByLabel('Senha', { exact: true }).fill(OWNER.password);
    await page.getByRole('button', { name: 'Entrar', exact: true }).click();
    await expect(page).not.toHaveURL(/\/entrar/, { timeout: 15_000 });

    const polls = () => pc.requests.filter((r) => r.path === '/auth/qr/poll').length;
    const pollsBefore = polls();
    release();
    await expect.poll(polls, { timeout: 15_000 }).toBeGreaterThan(pollsBefore);
    const refreshesBefore = pc.refreshCalls;
    await page.reload();
    await expect.poll(() => pc.refreshCalls, { timeout: 15_000 }).toBeGreaterThan(refreshesBefore);
    await expect(page).not.toHaveURL(/\/entrar/);
    expect(pc.role).toBe('owner');
    expect(pc.requests.some((r) => r.path === '/auth/qr/confirm')).toBe(false);
    await phone.context.close();
  });

  test('recusado no celular, o computador avisa e já mostra outro QR', async ({
    page,
    browser,
  }, info) => {
    const phone = await openPhone(browser, qr, true);
    await page.goto('/entrar');
    await openQr(page);
    await phone.page.goto(`/entrar/qr?codigo=${qr.requests[0].code}`);

    await phone.page.getByRole('button', { name: 'Cancelar', exact: true }).click();
    await expect(
      phone.page.getByRole('heading', { level: 1, name: 'Entrada Cancelada' }),
    ).toBeVisible();

    await expect(page.getByText('Recusado no celular.')).toBeVisible({ timeout: 15_000 });
    // Sem beco sem saída: o QR novo já está na tela, sem nenhum toque.
    await expect(page.getByRole('img', { name: 'QR para entrar pelo celular' })).toBeVisible();
    expect(pc.loggedIn).toBe(false);
    expect(qr.requests).toHaveLength(2);
    await screenshot(page, info.outputPath('pc-recusado.png'));
    await phone.context.close();
  });

  test('o QR se renova sozinho antes de vencer, com código e segredo novos', async ({ page }) => {
    qr.expiresIn = 6; // a margem nunca passa de um quarto da validade: a troca vem aos 4,5 s
    await page.goto('/entrar');
    await openQr(page);
    const bar = page.getByRole('progressbar', { name: 'Tempo até o próximo QR' });
    await expect(bar).toBeVisible();
    // A barra esvazia até a troca.
    await expect
      .poll(async () => Number(await bar.getAttribute('aria-valuenow')), { timeout: 5_000 })
      .toBeLessThan(100);

    await expect.poll(() => qr.requests.length, { timeout: 15_000 }).toBeGreaterThanOrEqual(2);
    expect(qr.requests[1].code).not.toBe(qr.requests[0].code);
    expect(qr.requests[1].secret).not.toBe(qr.requests[0].secret);
    await expect(page.getByRole('img', { name: 'QR para entrar pelo celular' })).toBeVisible();
  });

  /** Para o relógio do servidor simulado; o que ele devolve é o único jeito de o tempo passar lá. */
  function freezeServerClock(): (seconds: number) => void {
    let at = Date.now();
    qr.now = () => at;
    return (seconds) => (at += seconds * 1_000);
  }

  /** O celular abre o pedido atual do computador e confirma. */
  async function approveOnPhone(phone: Phone): Promise<void> {
    await phone.page.goto(`/entrar/qr?codigo=${qr.requests[0].code}`);
    await phone.page.getByRole('button', { name: 'Confirmar', exact: true }).click();
    await expect(phone.page.getByRole('heading', { name: 'Computador Liberado' })).toBeVisible();
  }

  test('um QR vencido não abre no celular', async ({ page, browser }) => {
    const advanceServer = freezeServerClock();
    const phone = await openPhone(browser, qr, true);
    await page.goto('/entrar');
    await openQr(page);
    const code = qr.requests[0].code;
    advanceServer(121);

    await phone.page.goto(`/entrar/qr?codigo=${code}`);
    await expect(phone.page.getByRole('heading', { level: 1, name: 'QR Vencido' })).toBeVisible();
    await phone.context.close();
  });

  test('aprovado perto do fim do QR, o computador ainda tem 60 s para confirmar', async ({
    page,
    browser,
  }) => {
    const advanceServer = freezeServerClock();
    const phone = await openPhone(browser, qr, true);
    await page.goto('/entrar');
    await openQr(page);
    advanceServer(100);
    const approved = page.waitForResponse(
      async (r) => r.url().endsWith('/auth/qr/poll') && (await r.json()).status === 'approved',
    );
    await approveOnPhone(phone);
    expect((await (await approved).json()).expiresIn).toBe(60);

    advanceServer(30);
    await confirmOnPc(page, GUEST);

    await expect.poll(() => pc.loggedIn).toBe(true);
    await phone.context.close();
  });

  test('passados 60 s da aprovação, confirmar no computador não entra e vem outro QR', async ({
    page,
    browser,
  }) => {
    const advanceServer = freezeServerClock();
    const phone = await openPhone(browser, qr, true);
    await page.goto('/entrar');
    await openQr(page);
    await approveOnPhone(phone);
    await expect(page.getByRole('button', { name: 'Confirmar Entrada' })).toBeVisible({
      timeout: 15_000,
    });
    advanceServer(61);

    await confirmOnPc(page, GUEST);

    await openQr(page);
    expect(qr.requests).toHaveLength(2);
    expect(pc.loggedIn).toBe(false);
    await phone.context.close();
  });

  test('um QR que já foi confirmado não vale de novo no celular', async ({ page, browser }) => {
    const phone = await openPhone(browser, qr, true);
    await page.goto('/entrar');
    await openQr(page);
    const code = qr.requests[0].code;
    await phone.page.goto(`/entrar/qr?codigo=${code}`);
    await phone.page.getByRole('button', { name: 'Confirmar', exact: true }).click();
    await expect(phone.page.getByRole('heading', { name: 'Computador Liberado' })).toBeVisible();

    await phone.page.goto(`/entrar/qr?codigo=${code}`);
    await expect(phone.page.getByRole('heading', { level: 1, name: 'QR Vencido' })).toBeVisible();
    await phone.context.close();
  });

  test('a página pública /conectar não tem o bloco: entrar por ele passa pelo login e volta', async ({
    page,
    browser,
  }, info) => {
    const phone = await openPhone(browser, qr, true);
    await page.goto('/conectar');
    const login = page.getByRole('link', { name: 'Entrar para Baixar' });
    await expect(login).toBeVisible();
    await expect(page.getByRole('img', { name: 'QR para entrar pelo celular' })).toHaveCount(0);
    expect(pc.requests.some((r) => r.path.startsWith('/auth/qr'))).toBe(false);

    await login.click();
    await openQr(page);
    await screenshot(page, info.outputPath('pc-conectar-qr.png'), { fullPage: true });

    await phone.page.goto(`/entrar/qr?codigo=${qr.requests[0].code}`);
    await phone.page.getByRole('button', { name: 'Confirmar', exact: true }).click();
    await confirmOnPc(page, GUEST);

    await expect(page).toHaveURL(/\/conectar$/, { timeout: 15_000 });
    await expect(page.getByText(`Você entrou como ${GUEST.displayName}.`)).toBeVisible();
    expect(pc.loggedIn).toBe(true);
    await phone.context.close();
  });

  test('a aba aberta escondida não pede QR até ser vista; escondida depois, pausa tudo', async ({
    context,
  }, info) => {
    const setVisibility = (target: Page, state: 'hidden' | 'visible') =>
      target.evaluate((value) => {
        Object.defineProperty(document, 'visibilityState', {
          configurable: true,
          get: () => value,
        });
        document.dispatchEvent(new Event('visibilitychange'));
      }, state);
    const qrCalls = () => pc.requests.filter((r) => r.path.startsWith('/auth/qr')).length;

    // Aba aberta já escondida: nenhum QR (nem consulta) até alguém vê-la.
    const hiddenPage = await context.newPage();
    await hiddenPage.addInitScript(() => {
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        get: () => 'hidden',
      });
    });
    await hiddenPage.goto('/entrar');
    await expect(
      hiddenPage.getByRole('heading', { level: 1, name: 'Entrar', exact: true }),
    ).toBeVisible();
    await hiddenPage.waitForTimeout(3_000);
    expect(qrCalls()).toBe(0);
    await setVisibility(hiddenPage, 'visible');
    await expect(
      hiddenPage.getByRole('img', { name: 'QR para entrar pelo celular' }),
    ).toBeVisible();
    expect(qr.requests).toHaveLength(1);
    await hiddenPage.close();

    // Aba à vista, depois escondida: tudo pausa; de volta, o QR segue na tela e as consultas voltam.
    const page = await context.newPage();
    await page.goto('/entrar');
    await openQr(page);
    await screenshot(page, info.outputPath('pc-entrar-qr-automatico.png'));
    await setVisibility(page, 'hidden');
    const whileHidden = qrCalls();
    await page.waitForTimeout(3_000);
    expect(qrCalls()).toBe(whileHidden);
    await setVisibility(page, 'visible');
    await expect(page.getByRole('img', { name: 'QR para entrar pelo celular' })).toBeVisible();
    await expect.poll(qrCalls, { timeout: 5_000 }).toBeGreaterThan(whileHidden);
  });

  test('quem já tem sessão neste computador não vê o bloco nem pede QR', async ({ page }) => {
    pc.loggedIn = true;
    await page.goto('/entrar');

    await expect(page).not.toHaveURL(/\/entrar/);
    expect(pc.requests.some((r) => r.path === '/auth/qr/start')).toBe(false);
  });
});

test.describe('celular: a tela de confirmar', () => {
  let qr: QrServerMock;

  test.beforeEach(() => {
    qr = newQrServer();
  });

  /** Um pedido aberto por "um computador" qualquer. */
  function seedRequest(): string {
    qr.requests.push({
      code: 'Qr1aaaaaaaaaaaaa',
      secret: 'segredo-do-pc',
      userAgent: WINDOWS_UA,
      status: 'pending',
    });
    return qr.requests[0].code;
  }

  test('sem sessão, passa pelo login e volta à confirmação com o código', async ({
    browser,
  }, info) => {
    const code = seedRequest();
    const phone = await openPhone(browser, qr, false);

    await phone.page.goto(`/entrar/qr?codigo=${code}`);
    await expect(phone.page).toHaveURL(/\/entrar\?next=/);
    await expect(
      phone.page.getByRole('heading', { level: 1, name: 'Entrar', exact: true }),
    ).toBeVisible();
    // No celular o bloco do QR não aparece: não há como escanear a própria tela.
    await expect(phone.page.getByText('Entre com o QR')).toHaveCount(0);
    expect(phone.identity.requests.some((r) => r.path === '/auth/qr/start')).toBe(false);

    await phone.page.getByLabel('E-mail').fill(GUEST.email);
    await phone.page.getByLabel('Senha', { exact: true }).fill(GUEST.password);
    await phone.page.getByRole('button', { name: 'Entrar', exact: true }).click();

    await expect(phone.page).toHaveURL(new RegExp(`/entrar/qr\\?codigo=${code}`));
    await expect(
      phone.page.getByRole('heading', { level: 1, name: 'Entrar no PC?' }),
    ).toBeVisible();
    await screenshot(phone.page, info.outputPath('celular-depois-do-login.png'));
    await phone.context.close();
  });

  test('sessão antiga e sem passkey: pede a senha, recusa a errada e aceita a certa', async ({
    browser,
  }, info) => {
    const code = seedRequest();
    qr.verification = 'password';
    qr.sameNetwork = false;
    const phone = await openPhone(browser, qr, true);
    await phone.page.goto(`/entrar/qr?codigo=${code}`);

    await expect(phone.page.getByText('Outra rede', { exact: true })).toBeVisible();
    await expect(phone.page.locator('li.warn')).toBeVisible();
    const password = phone.page.getByLabel('Senha', { exact: true });
    await expect(password).toBeVisible();
    await screenshot(phone.page, info.outputPath('celular-senha.png'));

    // Sem senha: o aviso aparece e nada é enviado.
    await phone.page.getByRole('button', { name: 'Confirmar', exact: true }).click();
    await expect(phone.page.getByText('Informe a sua senha.')).toBeVisible();
    expect(phone.identity.requests.some((r) => r.path === '/auth/qr/approve')).toBe(false);

    await password.fill('senha-errada-123');
    await phone.page.getByRole('button', { name: 'Confirmar', exact: true }).click();
    await expect(phone.page.getByText('Senha incorreta.')).toBeVisible();
    expect(qr.requests[0].status).toBe('pending');

    await password.fill(GUEST.password);
    await phone.page.getByRole('button', { name: 'Confirmar', exact: true }).click();
    await expect(phone.page.getByRole('heading', { name: 'Computador Liberado' })).toBeVisible();
    expect(qr.requests[0].status).toBe('approved');
    await phone.context.close();
  });

  test('com passkey, a confirmação abre o diálogo da passkey e, cancelada, nada é liberado', async ({
    browser,
  }, info) => {
    const code = seedRequest();
    qr.verification = 'passkey';
    const phone = await openPhone(browser, qr, true, 'owner');
    phone.identity.passkeys.push({
      id: 'p1',
      name: 'Celular',
      rawId: 'cmF3',
      createdAt: '2026-10-19T12:00:00Z',
      lastUsedAt: null,
    });
    await phone.page.goto(`/entrar/qr?codigo=${code}`);

    await phone.page.getByRole('button', { name: 'Confirmar', exact: true }).click();
    const dialog = phone.page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('liberar a entrada de um computador');
    await screenshot(phone.page, info.outputPath('celular-passkey.png'));

    await dialog.getByRole('button', { name: 'Cancelar' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(phone.page.getByRole('button', { name: 'Confirmar', exact: true })).toBeEnabled();
    expect(qr.requests[0].status).toBe('pending');
    await phone.context.close();
  });

  test('QR vencido, sem código ou sem conexão: um aviso curto, sem botão de confirmar', async ({
    browser,
  }, info) => {
    const phone = await openPhone(browser, qr, true);

    await phone.page.goto('/entrar/qr?codigo=Qr9aaaaaaaaaaaaa');
    await expect(phone.page.getByRole('heading', { level: 1, name: 'QR Vencido' })).toBeVisible();
    await expect(phone.page.getByText('Peça outro na tela do computador.')).toBeVisible();
    await expect(phone.page.getByRole('button', { name: 'Confirmar' })).toHaveCount(0);
    await screenshot(phone.page, info.outputPath('celular-vencido.png'));

    await phone.page.goto('/entrar/qr');
    await expect(phone.page.getByRole('heading', { level: 1, name: 'QR Vencido' })).toBeVisible();
    await phone.context.close();
  });

  test('a tela de confirmar não tem violação séria de acessibilidade', async ({ browser }) => {
    const code = seedRequest();
    qr.verification = 'password';
    const phone = await openPhone(browser, qr, true);
    await phone.page.goto(`/entrar/qr?codigo=${code}`);
    await expect(phone.page.getByLabel('Senha', { exact: true })).toBeVisible();

    const results = await new AxeBuilder({ page: phone.page }).analyze();

    expect(seriousViolations(results.violations)).toEqual([]);
    await phone.context.close();
  });
});
