import { ChildProcess, spawn } from 'node:child_process';
import { rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { Page, Response } from '@playwright/test';
import { expect, test, waitForServiceWorkerControl } from '../fixtures';

/**
 * A abertura do app traz a versão mais nova já na entrada: o worker busca a página na rede primeiro (com prazo curto) e só
 * usa a do precache sem rede, com o servidor lento ou com erro. Antes, a página vinha sempre do precache: depois de um deploy
 * o app abria na versão antiga e trocava depois, com uma segunda recarga.
 *
 * Usa o servidor de duas versões (`e2e/server/two-versions-server.mjs`): `b` é uma cópia do build com outro hash em todos
 * os arquivos, como um deploy.
 */
const DIST = resolve(process.env['UPDATE_E2E_DIST'] ?? 'dist/web/browser');
// O worker novo instala o precache inteiro (mais de cem arquivos) antes de poder assumir.
const SWITCH_TIMEOUT_MS = 45_000;
const LOADS_KEY = 'e2e.loads';
const SWAPS_KEY = 'e2e.swaps';
/** O prazo padrão da rede na abertura (NAVIGATION_NETWORK_TIMEOUT_MS) mais a folga de uma máquina disputada. */
const FALLBACK_BUDGET_MS = 1_500 + 2_500;
const SLOW_SERVER_MS = 10_000;
const DARK_BAR = '#101512';

let child: ChildProcess;
let origin = '';
let control = '';
let nextVersionDir = '';

async function setControl(path: string): Promise<void> {
  await fetch(`${control}${path}`);
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  // Fabricar a versão `b` copia o build inteiro: numa máquina disputada passa dos 30 s padrão de um gancho.
  test.setTimeout(180_000);
  child = spawn(process.execPath, ['e2e/server/two-versions-server.mjs', DIST], {
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise<void>((done, fail) => {
    let buffer = '';
    child.on('error', fail);
    child.on('exit', (code) => fail(new Error(`servidor de versões saiu com ${code}`)));
    child.stdout!.on('data', (chunk: Buffer) => {
      buffer += chunk.toString();
      for (const line of buffer.split('\n')) {
        if (!line.trim().startsWith('{')) continue;
        const info = JSON.parse(line) as { port?: number; tmp?: string; control?: number };
        if (info.port) {
          origin = `http://localhost:${info.port}`;
          nextVersionDir = info.tmp!;
        }
        if (info.control) control = `http://localhost:${info.control}`;
      }
      if (origin && control) done();
    });
  });
});

test.afterAll(async () => {
  child?.removeAllListeners('exit');
  child?.kill();
  if (nextVersionDir) await rm(nextVersionDir, { recursive: true, force: true });
});

test.beforeEach(async ({ context }) => {
  await setControl('/use?v=a');
  await setControl('/sw-delay?ms=0');
  await setControl('/api-delay?ms=0');
  await setControl('/page-delay?ms=0');
  await setControl('/me-delay?ms=0');
  await setControl('/owner?on=0');
  // Por aba (atravessa recargas): quantos documentos a aba carregou e quantas vezes o worker no comando mudou.
  await context.addInitScript(
    ([loads, swaps]) => {
      if (window !== window.top) return;
      const bump = (key: string) =>
        sessionStorage.setItem(key, String(Number(sessionStorage.getItem(key) ?? 0) + 1));
      bump(loads);
      navigator.serviceWorker?.addEventListener('controllerchange', () => bump(swaps));
    },
    [LOADS_KEY, SWAPS_KEY],
  );
});

const homeCards = (page: Page) => page.locator('article.card');
const mainScript = (page: Page) =>
  page
    .evaluate(() => document.querySelector('script[src^="main-"]')?.getAttribute('src') ?? '')
    .catch(() => '');
const counter = (page: Page, key: string) =>
  page.evaluate((k) => Number(sessionStorage.getItem(k) ?? 0), key).catch(() => -1);
const hasWaitingWorker = (page: Page) =>
  page.evaluate(async () => {
    const registration = await navigator.serviceWorker.getRegistration();
    return Boolean(registration?.waiting);
  });

async function openVersionA(page: Page): Promise<string> {
  await page.goto(`${origin}/`);
  await waitForServiceWorkerControl(page);
  await expect(homeCards(page).first()).toBeVisible();
  return mainScript(page);
}

/** Os arquivos com hash (`main-`, `chunk-`, `polyfills-`, `styles-`) que a página recebeu, com a origem de cada um. */
function recordHashedFiles(page: Page): Response[] {
  const seen: Response[] = [];
  page.on('response', (response) => {
    if (/\/(main|chunk|polyfills|styles)-[\w-]{8}\.(js|css)$/.test(response.url()))
      seen.push(response);
  });
  return seen;
}

test.describe('abertura com a versão mais nova', () => {
  test.setTimeout(120_000);

  test('abrir de novo depois de um deploy, com o worker antigo no comando, já mostra a versão nova e troca sem segunda recarga', async ({
    page,
    context,
  }) => {
    const before = await openVersionA(page);
    // A pessoa fecha o app; sai um deploy; ela abre de novo (o worker antigo segue no comando).
    await page.close();
    await setControl('/use?v=b');
    const fresh = await context.newPage();
    const files = recordHashedFiles(fresh);

    await fresh.goto(`${origin}/`);
    const first = await mainScript(fresh);
    expect(first, 'a primeira página já é a versão nova').not.toBe(before);
    expect(first).not.toBe('');
    await expect(homeCards(fresh).first()).toBeVisible();
    // Os arquivos com hash da versão nova vêm da rede: o precache do worker antigo não os tem.
    const mainFile = files.find((response) => response.url().endsWith(`/${first}`));
    expect(mainFile?.status()).toBe(200);
    expect(mainFile?.fromServiceWorker()).toBe(false);

    // Tela sem toque: o worker novo instala e assume sozinho, e a página (que já é dele) não recarrega.
    await expect
      .poll(() => counter(fresh, SWAPS_KEY), {
        message: 'o worker novo assumiu',
        timeout: SWITCH_TIMEOUT_MS,
      })
      .toBeGreaterThan(0);
    await expect.poll(() => hasWaitingWorker(fresh)).toBe(false);
    // Uma recarga que viesse depois da troca chegaria aqui dentro.
    await fresh.waitForTimeout(3_000);
    expect(await counter(fresh, LOADS_KEY), 'uma única carga de página').toBe(1);
    expect(await mainScript(fresh)).toBe(first);
    await expect(homeCards(fresh).first()).toBeVisible();
  });

  test('a página nova roda sob o worker antigo com nonce, manifest do módulo e tema, e o precache antigo fica intacto', async ({
    page,
    context,
  }) => {
    await page.emulateMedia({ colorScheme: 'dark' });
    const before = await openVersionA(page);
    // Texto digitado na janela antiga segura a troca: o worker antigo fica no comando enquanto a página nova é conferida.
    await page.evaluate(() => {
      const field = document.createElement('textarea');
      field.id = 'e2e-typed';
      document.body.append(field);
    });
    await page.locator('#e2e-typed').fill('texto que a troca perderia');
    await setControl('/use?v=b');

    const fresh = await context.newPage();
    await fresh.emulateMedia({ colorScheme: 'dark' });
    const files = recordHashedFiles(fresh);
    await fresh.goto(`${origin}/tv/`);
    const first = await mainScript(fresh);
    expect(first).not.toBe(before);
    await expect(fresh.getByRole('heading', { level: 1 })).toBeVisible();
    expect(await fresh.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);

    // Todos os arquivos com hash da versão nova vieram da rede, sem falha.
    expect(files.length).toBeGreaterThan(0);
    for (const response of files) {
      expect(response.status(), response.url()).toBe(200);
      expect(response.fromServiceWorker(), response.url()).toBe(false);
    }
    // O manifest do módulo, servido pelo worker antigo com a cor do tema guardado (a CSP com o nonce é conferida pelo
    // fixture: qualquer violação derruba o teste).
    await expect(fresh.locator('head link[rel="manifest"]')).toHaveAttribute(
      'href',
      '/tv/manifest.webmanifest',
    );
    const manifest = await fresh.evaluate(async () => {
      const response = await fetch('/tv/manifest.webmanifest');
      return (await response.json()) as { background_color?: string; start_url?: string };
    });
    expect(manifest.background_color).toBe(DARK_BAR);
    expect(manifest.start_url).toContain('/tv');

    // A versão nova chegou e espera (a janela antiga está ocupada): o worker antigo segue no comando.
    await expect
      .poll(() => hasWaitingWorker(fresh), { timeout: SWITCH_TIMEOUT_MS })
      .toBe(true);
    // Sem rede, a abertura vem do precache do worker no comando: a página guardada continua a da versão antiga.
    await context.setOffline(true);
    await fresh.goto(`${origin}/`);
    expect(await mainScript(fresh)).toBe(before);
    await fresh.goto(`${origin}/tv/`);
    expect(await mainScript(fresh)).toBe(before);
    await context.setOffline(false);
    await expect(page.locator('#e2e-typed')).toHaveValue('texto que a troca perderia');
  });

  test('sem rede, a abertura vem do precache na hora', async ({ page, context }) => {
    const before = await openVersionA(page);
    await page.close();
    await context.setOffline(true);
    const offline = await context.newPage();
    const startedAt = Date.now();
    await offline.goto(`${origin}/`);
    await expect(homeCards(offline).first()).toBeVisible();
    const elapsed = Date.now() - startedAt;
    expect(await mainScript(offline)).toBe(before);
    expect(elapsed, `abriu em ${elapsed} ms`).toBeLessThan(FALLBACK_BUDGET_MS);
    await context.setOffline(false);
  });

  test('com o servidor lento, a abertura usa o precache dentro do prazo', async ({
    page,
    context,
  }) => {
    const before = await openVersionA(page);
    await page.close();
    await setControl(`/page-delay?ms=${SLOW_SERVER_MS}`);
    const slow = await context.newPage();
    const startedAt = Date.now();
    await slow.goto(`${origin}/`, { waitUntil: 'domcontentloaded' });
    const elapsed = Date.now() - startedAt;
    expect(await mainScript(slow)).toBe(before);
    expect(elapsed, `abriu em ${elapsed} ms`).toBeLessThan(FALLBACK_BUDGET_MS);
    await expect(homeCards(slow).first()).toBeVisible();
  });
});
