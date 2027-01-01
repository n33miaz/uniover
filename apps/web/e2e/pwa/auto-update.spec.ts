import { ChildProcess, spawn } from 'node:child_process';
import { rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { Page } from '@playwright/test';
import { expect, test, waitForServiceWorkerControl } from '../fixtures';

/**
 * Atualização totalmente automática: com a versão `a` aberta, um deploy (`b`) chega e o app passa sozinho para a versão
 * nova, sem toque e sem nunca mostrar o aviso de versão nova. Cobre os dois jeitos de a pessoa "entrar": voltar ao app que
 * já estava aberto (a aba volta a ficar à vista) e abrir o app de novo com o worker antigo ainda no comando. Enquanto a
 * pessoa segura a versão nova (texto digitado), ela espera calada e entra com o campo limpo.
 *
 * Usa o mesmo servidor de duas versões do e2e de atualização (`e2e/server/two-versions-server.mjs`): `b` é uma cópia do
 * build com outro hash em todos os arquivos.
 */
const DIST = resolve(process.env['UPDATE_E2E_DIST'] ?? 'dist/web/browser');
// O worker novo instala o precache inteiro (mais de cem arquivos) antes de poder assumir: numa máquina disputada isso
// passa de alguns segundos.
const SWITCH_TIMEOUT_MS = 45_000;
const BANNER_SEEN_KEY = 'e2e.update-banner-seen';
// Atraso de cada arquivo estático no teste de tempo de instalação.
const ASSET_DELAY_MS = 200;
const RELOADED_MID_SEARCH_KEY = 'e2e.reloaded-mid-search';
// Quanto a busca fica presa no teste da recarga: bem mais que a leitura da página nova, que a dispara.
const SEARCH_ANSWER_DELAY_MS = 3_000;

let child: ChildProcess;
let origin = '';
let control = '';
let nextVersionDir = '';

async function setControl(path: string): Promise<void> {
  await fetch(`${control}${path}`);
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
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
  await setControl('/sw-fail?on=0');
  await setControl('/page-delay?ms=0');
  await setControl('/asset-delay?ms=0');
  await setControl('/api-delay?ms=0');
  await setControl('/me-delay?ms=0');
  await setControl('/owner?on=0');
  // Marca, para a aba inteira (atravessa recargas), se a faixa de versão nova chegou a existir em algum momento.
  await context.addInitScript((key) => {
    const check = () => {
      if (
        document.querySelector('app-update-banner .banner, app-update-banner [role="alertdialog"]')
      )
        sessionStorage.setItem(key, '1');
    };
    new MutationObserver(check).observe(document, { childList: true, subtree: true });
  }, BANNER_SEEN_KEY);
});

const homeCards = (page: Page) => page.locator('article.card');
const mainScript = (page: Page) =>
  page
    .evaluate(() => document.querySelector('script[src^="main-"]')?.getAttribute('src') ?? '')
    .catch(() => '');
const hasWaitingWorker = (page: Page) =>
  page
    .evaluate(async () => Boolean((await navigator.serviceWorker.getRegistration())?.waiting))
    .catch(() => false);
const bannerSeen = (page: Page) =>
  page.evaluate((key) => sessionStorage.getItem(key) === '1', BANNER_SEEN_KEY);

async function openVersionA(page: Page): Promise<string> {
  await page.goto(`${origin}/`);
  await waitForServiceWorkerControl(page);
  await expect(homeCards(page).first()).toBeVisible();
  return mainScript(page);
}

test.describe('atualização automática', () => {
  // Duas versões, instalação do precache inteiro e uma recarga por janela.
  test.setTimeout(120_000);

  /**
   * O worker novo guarda a casca inteira (mais de 200 arquivos) antes de poder assumir. Buscando um arquivo por vez, cada
   * resposta lenta somava ao total: no iPhone com a máquina ocupada a instalação passava de 40 s e a troca das janelas
   * estourava o prazo. Com cada arquivo demorando 200 ms, um por vez leva no mínimo arquivos x 200 ms (mais de 30 s);
   * alguns ao mesmo tempo, uma fração disso (o Chromium soma a cada arquivo a gravação no cache, por isso o atraso alto).
   */
  test('o worker novo instala a casca em poucos segundos mesmo com cada arquivo demorando a chegar', async ({
    page,
  }) => {
    await openVersionA(page);
    await setControl(`/asset-delay?ms=${ASSET_DELAY_MS}`);
    await setControl('/use?v=b');
    const install = await page.evaluate(async () => {
      const registration = (await navigator.serviceWorker.getRegistration())!;
      const start = performance.now();
      await registration.update();
      const worker = registration.installing;
      if (!worker) return { state: 'none', ms: performance.now() - start };
      await new Promise<void>((done) => {
        const check = () => {
          if (worker.state !== 'installing') done();
        };
        worker.addEventListener('statechange', check);
        check();
      });
      return { state: worker.state as string, ms: performance.now() - start };
    });
    const { delayedAssets } = (await (await fetch(`${control}/state`)).json()) as {
      delayedAssets: number;
    };
    expect(delayedAssets, 'a casca nova veio da rede, com o atraso').toBeGreaterThan(100);
    expect(install.state, 'a versão nova instalou').not.toMatch(/^(none|redundant)$/);
    // Um por vez nunca fica abaixo de arquivos x atraso; a folga cobre a máquina disputada da CI.
    expect(install.ms).toBeLessThan(delayedAssets * ASSET_DELAY_MS * 0.6);
  });

  test('ao voltar ao app aberto, a versão nova entra sozinha e o aviso nunca aparece', async ({
    page,
  }) => {
    const before = await openVersionA(page);
    await setControl('/use?v=b');

    // A pessoa volta ao app: a aba fica à vista de novo (o que o app usa para procurar versão nova).
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));

    await expect
      .poll(() => mainScript(page), {
        message: 'a versão nova assumiu sem toque',
        timeout: SWITCH_TIMEOUT_MS,
      })
      .not.toBe(before);
    await expect(homeCards(page).first()).toBeVisible({ timeout: 20_000 });
    expect(await bannerSeen(page)).toBe(false);
  });

  test('ao voltar ao app, a página nova entra sem esperar o worker novo chegar', async ({
    page,
  }) => {
    const before = await openVersionA(page);
    // O worker novo não chega (a busca dele cai): só a comparação da página com a do servidor pode trocar a tela.
    await setControl('/sw-fail?on=1');
    await setControl('/use?v=b');

    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));

    await expect
      .poll(() => mainScript(page), {
        message: 'a página nova entrou na volta ao app',
        timeout: 10_000,
      })
      .not.toBe(before);
    await expect(homeCards(page).first()).toBeVisible({ timeout: 20_000 });
    expect(await bannerSeen(page)).toBe(false);
  });

  /**
   * No WebKit o worker novo só recebe o `install` depois que a página que pediu a busca recebe a resposta dela. A recarga pela
   * página nova, no meio da busca, às vezes perdia essa resposta e o worker ficava em `installing` para sempre. A janela no
   * navegador é de milissegundos: aqui a busca fica presa, e a recarga não pode sair antes dela.
   */
  test('ao voltar ao app, a recarga pela página nova espera a busca de versão nova responder', async ({
    page,
  }) => {
    const before = await openVersionA(page);
    await page.evaluate(
      ([key, ms]) => {
        const update = ServiceWorkerRegistration.prototype.update;
        ServiceWorkerRegistration.prototype.update = async function (
          this: ServiceWorkerRegistration,
        ) {
          const markReload = () => sessionStorage.setItem(key, '1');
          addEventListener('pagehide', markReload);
          try {
            // Presa antes de ir ao navegador: com o worker novo já a caminho, a recarga poderia vir da troca dele.
            await new Promise((done) => setTimeout(done, ms));
            return await update.call(this);
          } finally {
            removeEventListener('pagehide', markReload);
          }
        };
      },
      [RELOADED_MID_SEARCH_KEY, SEARCH_ANSWER_DELAY_MS] as const,
    );
    await setControl('/use?v=b');

    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));

    await expect
      .poll(() => mainScript(page), {
        message: 'a página nova entrou na volta ao app',
        timeout: SWITCH_TIMEOUT_MS,
      })
      .not.toBe(before);
    await expect(homeCards(page).first()).toBeVisible({ timeout: 20_000 });
    expect(
      await page.evaluate((key) => sessionStorage.getItem(key), RELOADED_MID_SEARCH_KEY),
      'a recarga esperou a resposta da busca',
    ).toBeNull();
    expect(await bannerSeen(page)).toBe(false);
  });

  test('com o servidor lento e a tela em uso, a abertura termina na versão nova', async ({
    page,
  }) => {
    const before = await openVersionA(page);
    await setControl('/use?v=b');
    // Mais que o prazo da abertura: a primeira página vem do precache, velha.
    await setControl('/page-delay?ms=2000');
    await page.goto(`${origin}/`);
    expect(await mainScript(page)).toBe(before);

    await expect
      .poll(
        async () => {
          await page
            .evaluate(() => window.dispatchEvent(new PointerEvent('pointerdown')))
            .catch(() => undefined);
          return mainScript(page);
        },
        { message: 'a página nova entrou na mesma abertura', timeout: 15_000 },
      )
      .not.toBe(before);
    await expect(homeCards(page).first()).toBeVisible({ timeout: 20_000 });
  });

  test('ao abrir o app com o worker antigo no comando, a versão nova entra sozinha e sem aviso', async ({
    page,
  }) => {
    const before = await openVersionA(page);
    await setControl('/use?v=b');

    // A pessoa fecha e abre o app de novo: a casca antiga vem do precache do worker antigo.
    await page.goto(`${origin}/`);
    await expect
      .poll(() => mainScript(page), {
        message: 'a versão nova assumiu sem toque',
        timeout: SWITCH_TIMEOUT_MS,
      })
      .not.toBe(before);
    await expect(homeCards(page).first()).toBeVisible({ timeout: 20_000 });
    expect(await bannerSeen(page)).toBe(false);
  });

  test('com texto digitado na tela, a versão nova espera sem aviso e só entra, sozinha, com o campo limpo', async ({
    page,
  }) => {
    const before = await openVersionA(page);
    // Um campo qualquer editado pela pessoa (o app conta qualquer campo de texto editado, mesmo de uma tela sem registro).
    await page.evaluate(() => {
      const field = document.createElement('textarea');
      field.id = 'e2e-typed';
      document.body.append(field);
    });
    const field = page.locator('#e2e-typed');
    await field.fill('texto que a recarga perderia');
    await setControl('/use?v=b');
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));

    await expect
      .poll(
        () =>
          page.evaluate(async () => {
            const registration = await navigator.serviceWorker.getRegistration();
            return registration?.waiting !== null && registration?.waiting !== undefined;
          }),
        { message: 'a versão nova chegou e espera', timeout: SWITCH_TIMEOUT_MS },
      )
      .toBe(true);
    // Várias rodadas da nova tentativa automática (3 s cada) passam sem recarregar por cima do texto.
    await page.waitForTimeout(8_000);
    expect(await bannerSeen(page), 'a versão nova espera sem aviso').toBe(false);
    expect(await mainScript(page)).toBe(before);
    await expect(field).toHaveValue('texto que a recarga perderia');

    await field.fill('');
    await expect
      .poll(() => mainScript(page), {
        message: 'a versão nova assumiu sem toque',
        timeout: SWITCH_TIMEOUT_MS,
      })
      .not.toBe(before);
    await expect(homeCards(page).first()).toBeVisible({ timeout: 20_000 });
    expect(await bannerSeen(page)).toBe(false);
  });

  /**
   * O caso do dono: no celular, cada app instalado do UniOver (o principal, o da TV, o do Treino) é uma janela que fica viva
   * em segundo plano. A troca automática só acontecia com uma janela só, então com outro app aberto a versão nova ficava
   * esperando para sempre e o aviso pedia um toque.
   */
  test('com outro app do UniOver aberto em segundo plano, as duas janelas passam sozinhas para a versão nova', async ({
    page,
    context,
  }) => {
    const before = await openVersionA(page);
    const other = await context.newPage();
    await other.goto(`${origin}/tv/`);
    await waitForServiceWorkerControl(other);
    expect(await mainScript(other)).toBe(before);
    await setControl('/use?v=b');

    await page.bringToFront();
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));

    for (const each of [page, other]) {
      await expect
        .poll(() => mainScript(each), {
          message: 'a versão nova assumiu sem toque',
          timeout: SWITCH_TIMEOUT_MS,
        })
        .not.toBe(before);
    }
    await expect(homeCards(page).first()).toBeVisible({ timeout: 20_000 });
    expect(await bannerSeen(page)).toBe(false);
    expect(await bannerSeen(other)).toBe(false);
  });

  test('com texto digitado em outra janela do UniOver, ela e o worker antigo ficam até o campo ficar limpo', async ({
    page,
    context,
  }) => {
    const before = await openVersionA(page);
    const other = await context.newPage();
    await other.goto(`${origin}/tv/`);
    await waitForServiceWorkerControl(other);
    await other.evaluate(() => {
      const field = document.createElement('textarea');
      field.id = 'e2e-typed';
      document.body.append(field);
    });
    const field = other.locator('#e2e-typed');
    await field.fill('texto na outra janela');
    await setControl('/use?v=b');

    await page.bringToFront();
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await expect
      .poll(() => hasWaitingWorker(page), {
        message: 'a versão nova chegou e espera',
        timeout: SWITCH_TIMEOUT_MS,
      })
      .toBe(true);
    // Várias rodadas da nova tentativa automática (3 s cada): a janela à vista pergunta às outras e espera.
    await page.waitForTimeout(8_000);
    // A janela limpa já abriu a página nova, ainda sob o worker antigo: a outra não perde nada com isso.
    expect(await mainScript(page)).not.toBe(before);
    expect(await hasWaitingWorker(page)).toBe(true);
    // A outra janela ocupada segura o worker novo, e nenhuma das duas avisa.
    expect(await bannerSeen(page)).toBe(false);
    expect(await bannerSeen(other)).toBe(false);
    expect(await mainScript(other)).toBe(before);
    await expect(field).toHaveValue('texto na outra janela');

    await field.fill('');
    for (const each of [page, other]) {
      await expect
        .poll(() => mainScript(each), {
          message: 'a versão nova assumiu sem toque',
          timeout: SWITCH_TIMEOUT_MS,
        })
        .not.toBe(before);
    }
    // A janela que não pediu a troca recarrega quando o worker muda: a leitura espera essa recarga passar.
    for (const each of [page, other])
      await expect.poll(() => bannerSeen(each).catch(() => null)).toBe(false);
  });
});
