import { ChildProcess, spawn } from 'node:child_process';
import { rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { BrowserContext, Page } from '@playwright/test';
import { expect, screenshot, test, waitForServiceWorkerControl } from '../fixtures';

/**
 * Reproduz o defeito do botão "Atualizar": a página ficava só com o fundo e a pessoa precisava recarregar à mão.
 *
 * Como: um servidor próprio serve o build como versão `a`; no meio do teste passa a servir a versão `b`, uma cópia com
 * outro hash em todos os arquivos (um deploy), com nenhum nome da versão antiga. A versão `b` obedece ao pedido de
 * troca com atraso (um aparelho lento) e a API demora a responder, que é o que faz a casca recarregada pedir o pedaço
 * da tela (a rota da Início) depois de o worker novo já ter apagado o cache da versão antiga. Antes do conserto o
 * recarregamento por prazo fixo (1,5 s) subia a casca antiga e a tela ficava vazia; o teste falha nesse caso.
 *
 * O build servido como `a` é `dist/web/browser` (o que o `npm run build` gerou) ou o de `UPDATE_E2E_DIST`. Com
 * `UPDATE_E2E_LEGACY=1` o teste não exige o esqueleto: serve para rodar contra um build anterior ao conserto e ver a
 * falha original (a Início nunca aparece depois do toque).
 */
const DIST = resolve(process.env['UPDATE_E2E_DIST'] ?? 'dist/web/browser');
const LEGACY = process.env['UPDATE_E2E_LEGACY'] === '1';
const SW_DELAY_MS = 2_800;
// O aviso de versão nova só sai depois de o worker novo instalar o precache inteiro (mais de cem arquivos): numa máquina
// disputada isso passa dos 5 s padrão, e o teste falhava ali, antes de tocar em Atualizar, sem relação com a tela vazia.
const BANNER_TIMEOUT_MS = 30_000;
// `UPDATE_E2E_API_DELAY_MS` alonga a espera da API (e, com ela, o momento em que a casca recarregada pede o pedaço da tela).
const API_DELAY_MS = Number(process.env['UPDATE_E2E_API_DELAY_MS'] ?? 2_000);
// `LAST_RELOAD_KEY` in `pwa-update.service.ts`: a window that has just reloaded does not reload again for a new worker.
const LAST_RELOAD_KEY = 'uniover.update.last-reload';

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

/**
 * O que a página viu de errado (pedaços de código que o servidor negou, erros de console e de página): anexado a cada
 * teste e impresso quando ele falha, para o relatório citar a causa e não só "não apareceu".
 */
let diagnostics: string[] = [];
let startedAt = 0;
const TRACE = process.env['UPDATE_E2E_TRACE'] === '1';

test.beforeEach(async ({ page, context }) => {
  // Estes testes cobrem o caminho do toque no aviso, que por padrão não aparece mais (a atualização é automática): a chave
  // devolve a regra antiga só neste navegador de teste. O padrão tem o próprio e2e em `e2e/pwa/auto-update.spec.ts`.
  await context.addInitScript(() => localStorage.setItem('uniover.update.tap-notice', '1'));
  diagnostics = [];
  startedAt = Date.now();
  page.on('response', (response) => {
    const chunk = /\/chunk-[\w-]+\.js$/.test(response.url());
    if (chunk && (response.status() >= 400 || TRACE))
      diagnostics.push(
        `${Date.now() - startedAt} ms ${response.status()} ${response.fromServiceWorker() ? 'sw' : 'rede'} ${response.url()}`,
      );
  });
  page.on('console', (message) => {
    if (message.type() === 'error') diagnostics.push(`console.error: ${message.text()}`);
  });
  page.on('pageerror', (error) => diagnostics.push(`pageerror: ${error.message}`));
  await setControl('/use?v=a');
  await setControl('/sw-delay?ms=0');
  await setControl('/api-delay?ms=0');
  await setControl('/me-delay?ms=0');
  await setControl('/owner?on=0');
});

test.afterEach(async () => {
  const info = test.info();
  await info.attach('diagnostico', { body: diagnostics.join('\n') || '(nada)' });
  if (info.status !== info.expectedStatus)
    console.log(`[diagnostico] ${info.title}\n${diagnostics.join('\n')}`);
});

const banner = (page: Page) =>
  page.getByRole('status').filter({ hasText: 'Nova versão disponível' });
const homeCards = (page: Page) => page.locator('article.card');
const skeleton = (page: Page) => page.locator('app-update-skeleton .bs-root');
const mainScript = (page: Page) =>
  page.evaluate(() => document.querySelector('script[src^="main-"]')?.getAttribute('src') ?? '');

/** Abre a versão `a` já com o worker no controle e a Início na tela. */
async function openVersionA(page: Page): Promise<string> {
  await page.goto(`${origin}/`);
  await waitForServiceWorkerControl(page);
  await expect(homeCards(page).first()).toBeVisible();
  return mainScript(page);
}

test.describe('atualização com a casca antiga já aberta', () => {
  /**
   * O defeito do dono (iPhone, 0.6.0): sessão válida, mas a leitura da conta (`/me`, o banco acordando) demora. O guarda
   * de boas-vindas esperava essa leitura sem teto, a primeira navegação não terminava, o vigia de 10 s recarregava a
   * página (e a espera recomeçava), depois liberava o esqueleto sobre uma tela vazia: dois recarregamentos, dezenas de
   * segundos de brilho sem fim e o fundo vazio até a API responder. Com o teto no guarda, a Início sai em poucos segundos
   * com uma única recarga e o vigia nem chega a disparar.
   */
  test('com a conta do dono lenta, a Início aparece com uma única recarga e sem tela vazia', async ({
    page,
    context,
  }) => {
    await context.addInitScript(() => {
      const state = window as unknown as { __blankFrames: number };
      state.__blankFrames = 0;
      // Depois que a página nova pintou algo, nenhum quadro pode ficar sem o esqueleto e sem a Início ao mesmo tempo.
      const tick = () => {
        const hasSkeleton = !!document.querySelector('app-update-skeleton .bs-root');
        const hasHome = !!document.querySelector('article.card');
        if (!hasHome && !hasSkeleton && document.querySelector('app-root > *'))
          state.__blankFrames++;
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    await setControl('/owner?on=1');
    await openVersionA(page);

    await setControl('/use?v=b');
    await setControl(`/sw-delay?ms=${SW_DELAY_MS}`);
    await setControl('/api-delay?ms=300');
    await setControl('/me-delay?ms=30000');
    await page.evaluate(async () => {
      const registration = await navigator.serviceWorker.getRegistration();
      await registration?.update();
    });
    await expect(banner(page)).toBeVisible({ timeout: BANNER_TIMEOUT_MS });

    const timeOrigin = await page.evaluate(() => performance.timeOrigin);
    // `load` (e não `framenavigated`): o roteador também troca o endereço no mesmo documento, e isso não é recarga.
    let documents = 0;
    page.on('load', () => documents++);
    const tappedAt = Date.now();
    await banner(page).getByRole('button', { name: 'Atualizar' }).click();
    await expect(skeleton(page)).toBeVisible({ timeout: 1_000 });

    // Primeiro a recarga (até lá a Início que se vê é a da casca antiga, por baixo do esqueleto).
    await expect
      .poll(() => page.evaluate(() => performance.timeOrigin).catch(() => timeOrigin), {
        message: 'a página recarregou',
        timeout: 20_000,
      })
      .not.toBe(timeOrigin);
    await expect(homeCards(page).first()).toBeVisible({ timeout: 20_000 });
    await expect(skeleton(page)).toHaveCount(0);
    const elapsed = Date.now() - tappedAt;
    // Uma recarga só: o vigia da carga (10 s) nunca disparou, nem deixou rastro.
    expect(documents).toBe(1);
    expect(await page.evaluate(() => sessionStorage.getItem('uniover.update.watchdog'))).toBeNull();
    // Nem a recuperação de pedaço de código ausente entrou em cena (nenhum pedido de chunk falhou).
    expect(
      await page.evaluate(() => sessionStorage.getItem('uniover.update.chunk-recovery')),
    ).toBeNull();
    // O defeito do dono vem primeiro: nenhum quadro vazio, e só depois o tempo (que numa máquina disputada oscila).
    expect(
      await page.evaluate(() => (window as never as { __blankFrames: number }).__blankFrames),
    ).toBe(0);
    // A leitura da conta leva 30 s; a Início não a espera (só o teto do guarda, 3 s da sessão + 1,5 s da conta). O limite
    // fica bem abaixo dos 30 s para provar que não esperou, e com folga para a máquina lenta.
    expect(elapsed).toBeLessThan(25_000);
  });

  test('o toque em Atualizar cobre a tela com o esqueleto e termina na versão nova com a Início', async ({
    page,
    context,
  }, info) => {
    // Guarda se o esqueleto chegou a existir em cada documento (a recarga recomeça tudo; o script roda de novo).
    await context.addInitScript(() => {
      (window as unknown as { __skeletonSeen: boolean }).__skeletonSeen = false;
      new MutationObserver(() => {
        if (document.querySelector('app-update-skeleton .bs-root'))
          (window as unknown as { __skeletonSeen: boolean }).__skeletonSeen = true;
      }).observe(document, { childList: true, subtree: true });
    });
    const before = await openVersionA(page);

    // O "deploy": a versão b passa a ser servida, lenta para ativar, e a API fica lenta.
    await setControl('/use?v=b');
    await setControl(`/sw-delay?ms=${SW_DELAY_MS}`);
    await setControl(`/api-delay?ms=${API_DELAY_MS}`);
    await page.evaluate(async () => {
      const registration = await navigator.serviceWorker.getRegistration();
      await registration?.update();
    });
    await expect(banner(page)).toBeVisible({ timeout: BANNER_TIMEOUT_MS });

    const timeOrigin = await page.evaluate(() => performance.timeOrigin);
    await banner(page).getByRole('button', { name: 'Atualizar' }).click();
    // Logo no toque, o esqueleto de página inteira cobre tudo (não o "Atualizando…" quase invisível).
    if (!LEGACY) {
      await expect(skeleton(page)).toBeVisible({ timeout: 1_000 });
      if (info.project.name === 'iphone-12')
        await screenshot(page, 'test-results/update-skeleton-iphone-12.png');
    }

    await expect
      .poll(() => page.evaluate(() => performance.timeOrigin).catch(() => timeOrigin), {
        message: 'a página recarregou',
        timeout: 20_000,
      })
      .not.toBe(timeOrigin);
    // A página nova nasce já com o esqueleto e o mantém até o primeiro conteúdo: nada de fundo vazio.
    await expect(homeCards(page).first()).toBeVisible({ timeout: 20_000 });
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(/Bom dia|Boa tarde|Boa noite/);
    if (!LEGACY) {
      await expect(skeleton(page)).toHaveCount(0);
      expect(
        await page.evaluate(() => (window as never as { __skeletonSeen: boolean }).__skeletonSeen),
      ).toBe(true);
    }
    expect(await mainScript(page)).not.toBe(before);
    await expect(banner(page)).toHaveCount(0);
  });

  test('um pedaço de tela que sumiu no deploy faz o app se atualizar sozinho, uma vez', async ({
    page,
  }) => {
    const before = await openVersionA(page);

    // Um worker que assume a aba por pedido de outra a recarrega na hora (tela limpa), então a casca antiga só
    // sobrevive à troca quando essa recarga é negada: aqui, pela guarda da janela que acabou de recarregar. Sem
    // ela a aba recarregava em `/` no `controllerchange`, e a recarga em curso engolia a navegação abaixo (o roteador
    // falhava com a recuperação já em andamento, sem alvo), terminando na Início em vez de em `/conectar`.
    await page.evaluate((key) => sessionStorage.setItem(key, String(Date.now())), LAST_RELOAD_KEY);
    // Every document this window asks for from here on: the takeover must not reload it, and the recovery does it once.
    const documents: string[] = [];
    page.on('request', (request) => {
      if (request.isNavigationRequest()) documents.push(new URL(request.url()).pathname);
    });

    // O deploy chega e o worker novo assume (como se outra aba tivesse tocado em Atualizar): o cache da versão
    // antiga some, e esta aba ainda roda a casca antiga.
    await setControl('/use?v=b');
    await page.evaluate(async () => {
      const registration = await navigator.serviceWorker.getRegistration();
      await registration?.update();
      const worker = registration?.waiting ?? registration?.installing;
      if (!worker) throw new Error('sem worker novo');
      await new Promise<void>((done) => {
        navigator.serviceWorker.addEventListener('controllerchange', () => done(), { once: true });
        const post = () => worker.postMessage({ type: 'SKIP_WAITING' });
        if (worker.state === 'installed') post();
        else
          worker.addEventListener('statechange', () => {
            if (worker.state === 'installed') post();
          });
      });
    });
    expect(await mainScript(page)).toBe(before);

    // Navegar para uma tela cujo pedaço de código ainda não foi baixado: a rota falha (404) e o app reage.
    const timeOrigin = await page.evaluate(() => performance.timeOrigin);
    await page.evaluate(() => {
      history.pushState({}, '', '/conectar');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await expect
      .poll(() => page.evaluate(() => performance.timeOrigin).catch(() => timeOrigin), {
        message: 'a página se recarregou sozinha',
        timeout: 20_000,
      })
      .not.toBe(timeOrigin);
    await expect(page.getByRole('heading', { level: 1, name: 'Abra no Computador' })).toBeVisible({
      timeout: 20_000,
    });
    expect(await mainScript(page)).not.toBe(before);
    // Uma única recarga, direto na tela pedida: a guarda ficou marcada e a página nova não recarregou de novo.
    expect(documents).toEqual(['/conectar']);
    expect(
      await page.evaluate(() => sessionStorage.getItem('uniover.update.chunk-recovery')),
    ).not.toBeNull();
  });

  // App instalado de um módulo (escopo `/treino/`): a recarga de recuperação não pode pedir `/treino` (sem a barra
  // final), que está fora do escopo e faz o navegador mostrar a barra de endereço por cima do app.
  test('instalado em modo standalone, a recarga de recuperação continua dentro do escopo do módulo', async ({
    page,
  }) => {
    await page.addInitScript(() => {
      const real = window.matchMedia.bind(window);
      window.matchMedia = (query: string) => {
        if (!/display-mode:\s*standalone/.test(query)) return real(query);
        const target = new EventTarget();
        // Objeto simples com o formato de um MediaQueryList: `matches` e `media` do nativo só têm getter.
        return Object.assign(target, {
          matches: true,
          media: query,
          onchange: null,
          addListener: () => undefined,
          removeListener: () => undefined,
        }) as unknown as MediaQueryList;
      };
    });
    await openVersionA(page);
    await page.evaluate((key) => sessionStorage.setItem(key, String(Date.now())), LAST_RELOAD_KEY);
    await setControl('/use?v=b');
    await page.evaluate(async () => {
      const registration = await navigator.serviceWorker.getRegistration();
      await registration?.update();
      const worker = registration?.waiting ?? registration?.installing;
      if (!worker) throw new Error('sem worker novo');
      await new Promise<void>((done) => {
        navigator.serviceWorker.addEventListener('controllerchange', () => done(), { once: true });
        const post = () => worker.postMessage({ type: 'SKIP_WAITING' });
        if (worker.state === 'installed') post();
        else
          worker.addEventListener('statechange', () => {
            if (worker.state === 'installed') post();
          });
      });
    });

    const documents: string[] = [];
    page.on('request', (request) => {
      if (request.isNavigationRequest()) documents.push(new URL(request.url()).pathname);
    });
    const timeOrigin = await page.evaluate(() => performance.timeOrigin);
    await page.evaluate(() => {
      history.pushState({}, '', '/treino/');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await expect
      .poll(() => page.evaluate(() => performance.timeOrigin).catch(() => timeOrigin), {
        message: 'a página se recarregou sozinha',
        timeout: 20_000,
      })
      .not.toBe(timeOrigin);
    await page.waitForLoadState('load');
    expect(documents.length).toBeGreaterThan(0);
    expect(documents.filter((path) => path === '/treino')).toEqual([]);
    expect(documents).toContain('/treino/');
  });
});

/**
 * O toque em Atualizar tem de terminar na versão nova mesmo quando o worker novo não assume depressa ou é trocado no
 * meio. O defeito (iPhone, "o botão de atualizar ainda está bugado"): o prazo de ativação estourava, ou o worker que
 * recebeu o pedido virava `redundant` porque outro deploy chegou, e a página recarregava mesmo assim. Sob o worker antigo
 * a recarga devolve a casca antiga (ele a serve do próprio precache): o esqueleto piscava, a versão não mudava e o aviso
 * continuava na tela.
 */
test.describe('atualização quando o worker novo demora ou é substituído', () => {
  const registrationState = (page: Page) =>
    page.evaluate(async () => {
      const registration = await navigator.serviceWorker.getRegistration();
      return { waiting: registration?.waiting?.state ?? null };
    });

  test('worker novo que não obedece no prazo: a recarga vem da rede e já na versão nova', async ({
    page,
    context,
  }) => {
    test.setTimeout(90_000);
    await setControl('/owner?on=1');
    const before = await openVersionA(page);

    await setControl('/use?v=b');
    // Bem acima do prazo de ativação (8 s): o pedido de troca não é obedecido a tempo.
    await setControl('/sw-delay?ms=25000');
    await page.evaluate(async () => {
      const registration = await navigator.serviceWorker.getRegistration();
      await registration?.update();
    });
    await expect(banner(page)).toBeVisible({ timeout: BANNER_TIMEOUT_MS });

    const timeOrigin = await page.evaluate(() => performance.timeOrigin);
    await banner(page).getByRole('button', { name: 'Atualizar' }).click();
    await expect
      .poll(() => page.evaluate(() => performance.timeOrigin).catch(() => timeOrigin), {
        message: 'a página recarregou',
        timeout: 30_000,
      })
      .not.toBe(timeOrigin);
    await expect(homeCards(page).first()).toBeVisible({ timeout: 20_000 });
    await expect(skeleton(page)).toHaveCount(0);
    expect(await mainScript(page)).not.toBe(before);
    await expect(banner(page)).toHaveCount(0);

    // O worker foi desfeito e a página nova registrou outro: sem rede a casca ainda abre (o precache foi remontado).
    await waitForServiceWorkerControl(page);
    await context.setOffline(true);
    await page.reload();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(/Bom dia|Boa tarde|Boa noite/);
    await context.setOffline(false);
  });

  test('worker trocado por outro deploy durante o toque: não recarrega na casca antiga e o aviso some', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await setControl('/owner?on=1');
    await openVersionA(page);

    await setControl('/use?v=b');
    await setControl('/sw-delay?ms=6000');
    await page.evaluate(async () => {
      const registration = await navigator.serviceWorker.getRegistration();
      await registration?.update();
    });
    await expect(banner(page)).toBeVisible({ timeout: BANNER_TIMEOUT_MS });

    await banner(page).getByRole('button', { name: 'Atualizar' }).click();
    await expect(skeleton(page)).toBeVisible({ timeout: 1_000 });
    // Outro deploy chega enquanto o worker `b` ainda não obedeceu: o servidor passa a servir outros bytes de worker, o
    // `b` vira `redundant` e o novo fica esperando.
    await setControl('/use?v=a');
    await page.evaluate(async () => {
      const registration = await navigator.serviceWorker.getRegistration();
      await registration?.update();
    });

    await expect(homeCards(page).first()).toBeVisible({ timeout: 30_000 });
    await expect(skeleton(page)).toHaveCount(0, { timeout: 30_000 });
    // O toque deixa a página sob o worker mais novo: nada esperando e nenhum aviso de versão.
    await expect(banner(page)).toHaveCount(0);
    await expect.poll(async () => (await registrationState(page)).waiting).toBeNull();
  });

  /** Duas abas do dono abertas na Início, já sob o worker (os pedidos delas, e o fluxo de eventos, nascem com ele no comando). */
  async function openTwoOwnerTabs(page: Page, context: BrowserContext): Promise<string> {
    await setControl('/owner?on=1');
    await openVersionA(page);
    await page.reload();
    await expect(homeCards(page).first()).toBeVisible();
    const other = await context.newPage();
    await other.goto(`${origin}/`);
    await expect(homeCards(other).first()).toBeVisible();
    await page.bringToFront();
    return mainScript(page);
  }

  /**
   * O defeito do dono (12/11, "cliquei umas 3 vezes e depois de carregar a notificação volta"): com o fluxo de eventos da
   * TV aberto, o worker antigo tinha sempre um pedido em curso (ele repassava a API) e, no Chrome, o worker novo não assume
   * enquanto isso. O prazo de 8 s estourava e, com outra aba aberta (o registro não pode ser desfeito), a página recarregava
   * sob o worker antigo: casca antiga, aviso de volta, a cada toque. Agora a API não passa pelo worker e um toque basta.
   */
  test('com outra aba aberta e o fluxo de eventos ligado, um toque troca a versão sem estourar o prazo', async ({
    page,
    context,
  }) => {
    test.setTimeout(90_000);
    const before = await openTwoOwnerTabs(page, context);

    await setControl('/use?v=b');
    await page.evaluate(async () => {
      const registration = await navigator.serviceWorker.getRegistration();
      await registration?.update();
    });
    await expect(banner(page)).toBeVisible({ timeout: BANNER_TIMEOUT_MS });

    const timeOrigin = await page.evaluate(() => performance.timeOrigin);
    const tappedAt = Date.now();
    await banner(page).getByRole('button', { name: 'Atualizar' }).click();
    await expect
      .poll(() => page.evaluate(() => performance.timeOrigin).catch(() => timeOrigin), {
        message: 'a página recarregou',
        timeout: 20_000,
      })
      .not.toBe(timeOrigin);
    // Bem abaixo do prazo de ativação (8 s): o worker novo assumiu assim que foi pedido.
    expect(Date.now() - tappedAt).toBeLessThan(7_500);
    await expect(homeCards(page).first()).toBeVisible({ timeout: 20_000 });
    expect(await mainScript(page)).not.toBe(before);
    await expect(banner(page)).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Tentar de Novo' })).toHaveCount(0);
  });

  /**
   * A atualização que não termina nunca vira laço: com outra aba aberta e o worker novo sem assumir no prazo, a página
   * não recarrega na versão antiga. O aviso diz uma vez que não deu, com "Tentar de Novo", e quando o worker enfim assume
   * a página recarrega sozinha, uma vez, já na versão nova.
   */
  test('worker novo que não obedece com outra aba aberta: avisa uma vez, sem recarregar na versão antiga', async ({
    page,
    context,
  }) => {
    test.setTimeout(120_000);
    const before = await openTwoOwnerTabs(page, context);

    await setControl('/use?v=b');
    await setControl('/sw-delay?ms=25000');
    await page.evaluate(async () => {
      const registration = await navigator.serviceWorker.getRegistration();
      await registration?.update();
    });
    await expect(banner(page)).toBeVisible({ timeout: BANNER_TIMEOUT_MS });

    let documents = 0;
    page.on('load', () => documents++);
    await banner(page).getByRole('button', { name: 'Atualizar' }).click();
    const retry = page.getByRole('button', { name: 'Tentar de Novo' });
    await expect(retry).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole('alert')).toHaveText(
      'Não deu para atualizar. Feche as outras abas do UniOver.',
    );
    await expect(skeleton(page)).toHaveCount(0);
    await expect(banner(page)).toHaveCount(0);
    expect(documents).toBe(0);
    expect(await mainScript(page)).toBe(before);

    // O pedido de troca ficou de pé: quando o worker novo enfim obedece, a página recarrega uma vez e fica na versão nova.
    await expect
      .poll(() => mainScript(page).catch(() => before), { timeout: 40_000 })
      .not.toBe(before);
    await expect(homeCards(page).first()).toBeVisible({ timeout: 20_000 });
    await expect(retry).toHaveCount(0);
    await expect(banner(page)).toHaveCount(0);
    expect(documents).toBe(1);
  });
});

/**
 * Abertura com a conexão ruim (sem atualização): o guarda de entrada espera a sessão e a conta antes de a Início existir,
 * e nesse intervalo só havia o fundo vazio. Agora o esqueleto da Início cobre a espera, brilha com a mesma animação do resto
 * do app e sai quando a tela chega, sem nenhum quadro vazio entre os dois.
 */
test.describe('abertura lenta', () => {
  /** Anima o esqueleto? Nome de cada animação em andamento nos ossos (o brilho comum ou, em movimento reduzido, a pulsação). */
  const boneAnimations = (page: Page) =>
    page.evaluate(() =>
      Array.from(document.querySelectorAll('app-update-skeleton .bs-root .bone')).flatMap((bone) =>
        bone
          .getAnimations()
          .filter((animation) => animation.playState === 'running')
          .map((animation) => (animation as CSSAnimation).animationName),
      ),
    );

  async function slowOpen(page: Page, context: BrowserContext) {
    await context.addInitScript(() => {
      const state = window as unknown as { __blankLog: string[] };
      state.__blankLog = [];
      let bootedAt = 0;
      // Antes de o app subir não há o que desenhar (o pacote ainda baixa): a conta começa quando a casca existe e o esqueleto
      // já teve o prazo dele para entrar (300 ms mais uma folga). Dali em diante nenhum quadro fica sem ele e sem a Início.
      const tick = () => {
        const now = performance.now();
        if (!bootedAt && document.querySelector('app-root > *')) bootedAt = now;
        const covered = !!document.querySelector('app-update-skeleton .bs-root');
        const home = !!document.querySelector('article.card');
        if (bootedAt && now - bootedAt > 800 && !covered && !home && state.__blankLog.length < 5)
          state.__blankLog.push(`${Math.round(now - bootedAt)} ms depois de a casca subir`);
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    await setControl('/owner?on=1');
    // Cada pedido à API leva 2 s (a sessão e a conta): a primeira tela só sai depois do teto do guarda.
    await setControl('/api-delay?ms=2000');
    await page.goto(`${origin}/`);
  }

  test('a espera da primeira tela mostra o esqueleto animado e termina na Início, sem quadro vazio', async ({
    page,
    context,
  }, info) => {
    await slowOpen(page, context);
    await expect(skeleton(page)).toBeVisible({ timeout: 3_000 });
    await expect.poll(() => boneAnimations(page)).toContain('ui-shimmer');
    // Uma animação só: nenhum osso usa outro brilho (o da atualização já foi o "diferente" que o dono estranhou).
    expect(new Set(await boneAnimations(page))).toEqual(new Set(['ui-shimmer']));
    if (info.project.name === 'iphone-12')
      await screenshot(page, 'test-results/slow-open-skeleton-iphone-12.png');

    await expect(homeCards(page).first()).toBeVisible({ timeout: 20_000 });
    await expect(skeleton(page)).toHaveCount(0, { timeout: 5_000 });
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(/Bom dia|Boa tarde|Boa noite/);
    expect(
      await page.evaluate(() => (window as never as { __blankLog: string[] }).__blankLog),
      'quadros sem esqueleto e sem Início',
    ).toEqual([]);
  });

  test('com movimento reduzido a espera pulsa em vez de ficar parada', async ({
    page,
    context,
  }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await slowOpen(page, context);
    await expect(skeleton(page)).toBeVisible({ timeout: 3_000 });
    await expect.poll(() => boneAnimations(page)).toContain('ui-pulse');
    // Nada corre pela tela: só a opacidade muda.
    expect(await boneAnimations(page)).not.toContain('ui-shimmer');

    await expect(homeCards(page).first()).toBeVisible({ timeout: 20_000 });
    await expect(skeleton(page)).toHaveCount(0, { timeout: 5_000 });
  });
});
