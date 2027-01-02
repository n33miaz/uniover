import AxeBuilder from '@axe-core/playwright';
import { Locator, Page } from '@playwright/test';
import { GUEST, IdentityMock, mockIdentityApi } from '../auth/identity-mock';
import { expect, test } from '../fixtures';
import {
  HOT_STATE,
  SHORTCUTS,
  emitSse,
  installFakeEventSource,
  mockTvApi,
  TvMock,
  waitForTvStream,
} from '../tv/tv-mock';

// A API é simulada pelas rotas do Playwright, que não enxergam o que passa pelo service worker. E aqui a dica
// do atalho na tela de início fica LIGADA (o padrão dos outros testes é silenciá-la).

// A folha abre sozinha ~3 s depois da tela pronta; quem prova que ela NÃO abriu espera um pouco mais que isso.
export const AFTER_DELAY_MS = 3600;
// Onde vão os prints; quem roda pode apontar para outra pasta.
export const SHOTS = process.env['INSTALL_HINT_SHOTS'] ?? 'test-results/install-hint';

// Agentes de usuário representativos dos formatos documentados (não são capturas de aparelhos reais).
const WEBKIT = 'AppleWebKit/605.1.15 (KHTML, like Gecko)';
const IPHONE = `Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) ${WEBKIT}`;
export const UA = {
  safari: `${IPHONE} Version/17.5 Mobile/15E148 Safari/604.1`,
  chrome: `${IPHONE} CriOS/126.0.6478.153 Mobile/15E148 Safari/604.1`,
  instagram: `${IPHONE} Mobile/21F90 Instagram 340.0.0.28.101 (iPhone14,5; iOS 17_5; pt_BR; pt-BR; scale=3.00; 1170x2532; 600000000)`,
  android:
    'Mozilla/5.0 (Linux; Android 14; SM-S711B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36',
};

export let identity: IdentityMock;
export let tv: TvMock;

/** Opções e mocks comuns: cada arquivo da dica chama isto uma vez, no topo. */
export function setupInstallHint() {
  // `actionTimeout`: o padrão do Playwright é SEM prazo para cliques, prints e esperas de ação; um passo que trava no
  // WebKit do runner deixava o teste calado por 90 s (o relatório só dizia "Test timeout"). Com prazo, a falha diz qual passo.
  test.use({ serviceWorkers: 'block', installHintSilenced: false, actionTimeout: 20_000 });

  test.beforeEach(async ({ context, page }) => {
    test.setTimeout(75_000);
    await page.clock.install();
    identity = await mockIdentityApi(context);
    tv = await mockTvApi(context, identity);
  });
}

export const sheetOf = (page: Page) =>
  page.getByRole('dialog', { name: 'Atalho na Tela de Início' });
export const rowOf = (page: Page) =>
  page.getByRole('button', { name: /^Adicionar à Tela de Início/ });

export async function signInAsOwner() {
  identity.role = 'owner';
  identity.loggedIn = true;
}

/** A convidada já existe e tem sessão: o app a reconhece pelo refresh, sem passar pelo convite. */
export async function signInAsGuest() {
  identity.guests.push({
    id: '00000000-0000-4000-8000-000000000051',
    displayName: GUEST.displayName,
    email: GUEST.email,
    password: GUEST.password,
    createdAt: '2026-10-19T15:00:00Z',
    disabledAt: null,
  });
  identity.role = 'guest';
  identity.loggedIn = true;
}

/**
 * O Chromium entrega o pedido de instalação (`beforeinstallprompt`) uma vez, cedo. Aqui ele é simulado: o script
 * dispara o evento até o app o guardar (o app o guarda chamando `preventDefault`, e `dispatchEvent` devolve falso).
 */
export async function simulateInstallPrompt(page: Page) {
  await page.addInitScript(() => {
    const timer = setInterval(() => {
      const event = new Event('beforeinstallprompt', { cancelable: true });
      Object.assign(event, {
        prompt: async () => {
          (window as unknown as { __installPrompted: boolean }).__installPrompted = true;
        },
        userChoice: Promise.resolve({ outcome: 'accepted' }),
      });
      if (!window.dispatchEvent(event)) clearInterval(timer);
    }, 150);
    setTimeout(() => clearInterval(timer), 20_000);
  });
}

/** Faz o app se achar aberto a partir da tela de início (no iOS, `navigator.standalone`). */
export async function simulateStandalone(page: Page) {
  await page.addInitScript(() => {
    Object.defineProperty(Navigator.prototype, 'standalone', {
      get: () => true,
      configurable: true,
    });
  });
}

/** O ambiente "de fábrica" de cada projeto: iPhone Safari no `iphone-12`; Android com o pedido nativo no `s23-fe`. */
export async function projectDefaultEnvironment(page: Page, project: string) {
  if (project === 's23-fe') await simulateInstallPrompt(page);
}

export async function showHome(page: Page) {
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(/Bom dia|Boa tarde|Boa noite/);
}

/** O controle da TV pronto: o fluxo em tempo real (falso) entrega o estado e os atalhos. */
export async function settleTv(page: Page) {
  await waitForTvStream(page, tv);
  await emitSse(page, 'tv.state', HOT_STATE);
  await emitSse(page, 'tv.shortcuts', SHORTCUTS);
  await expect(page.getByRole('heading', { level: 1, name: 'TV' })).toBeVisible();
}

export async function showTv(page: Page) {
  await installFakeEventSource(page);
  await page.goto('/tv');
  await settleTv(page);
}

/**
 * Espera as animações que têm fim acabarem, com teto de 5 s: print e axe só valem com a tela parada. Não usa
 * `animation.finished` nem `requestAnimationFrame` (sem prazo: se o navegador não entrega quadros, o teste ficava
 * pendurado até o limite); consulta o estado a cada 100 ms e, passado o teto, segue em frente.
 */
export async function settleAnimations(page: Page) {
  await page
    .waitForFunction(
      () =>
        document
          .getAnimations()
          .every(
            (animation) =>
              animation.playState !== 'running' ||
              animation.effect?.getComputedTiming().iterations === Infinity,
          ),
      undefined,
      { polling: 100, timeout: 5000 },
    )
    .catch(() => undefined);
}

/**
 * Troca o esquema de cores e espera o app aplicar (o `color-scheme` da raiz muda com o tema); sem isso o print pode
 * sair no esquema anterior, principalmente no WebKit.
 */
export async function useScheme(page: Page, scheme: 'light' | 'dark') {
  // Movimento reduzido junto: o axe e o print medem as cores finais; com a folha ainda entrando (opacidade parcial) o
  // contraste do botão primário saía abaixo do mínimo só no executor lento do WebKit do Linux.
  await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
  await expect
    .poll(() => page.evaluate(() => getComputedStyle(document.documentElement).colorScheme), {
      timeout: 10_000,
    })
    .toBe(scheme);
  await settleAnimations(page);
}

export async function expectNoSeriousViolations(page: Page) {
  const { violations } = await new AxeBuilder({ page }).analyze();
  const serious = violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  expect(
    serious.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`),
  ).toEqual([]);
}

/**
 * Axe estrito (qualquer gravidade, inclusive leve e moderada) só na folha aberta: o fundo da tela, inerte atrás dela,
 * tem as próprias conferências nos outros testes.
 */
export async function expectNoA11yViolationsInSheet(page: Page) {
  const { violations } = await new AxeBuilder({ page }).include('dialog[open]').analyze();
  expect(
    violations.map(
      (v) => `${v.impact} ${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`,
    ),
  ).toEqual([]);
}

/** Todo controle da folha tem pelo menos 44 px nos dois lados. */
export async function expectTargets44(page: Page) {
  const small = await sheetOf(page)
    .locator('button, a[href], input:not([aria-hidden="true"])')
    .evaluateAll((elements) =>
      elements
        .map((element) => {
          const box = element.getBoundingClientRect();
          return {
            name: (element.textContent ?? '').trim().slice(0, 30),
            w: box.width,
            h: box.height,
          };
        })
        .filter((box) => Math.min(box.w, box.h) < 43.5),
    );
  expect(small, 'alvos de toque com menos de 44 px').toEqual([]);
}

/** Um controle avulso (a linha de Ajustes ou de Personalizar) tem pelo menos 44 px nos dois lados. */
export async function expectTargets44Of(control: Locator) {
  const box = await control.boundingBox();
  expect(box, 'controle sem caixa na tela').not.toBeNull();
  expect(Math.min(box!.width, box!.height)).toBeGreaterThanOrEqual(43.5);
}

export async function expectSheetClosed(page: Page) {
  await expect(sheetOf(page)).toHaveCount(0);
}

/** O que o Safari faz depois de 7 dias sem uso (e o modo privado ao fechar): some tudo que o site guardou. */
export async function wipeSiteData(page: Page) {
  await page.evaluate(() => {
    localStorage.clear();
    sessionStorage.clear();
  });
}

/**
 * O que o aparelho guardou de um app (a raiz, por padrão). Depois de a sessão ser confirmada a memória é da conta
 * (`uniover.install-hint.v2.<conta>.<app>`); antes disso, e nas versões antigas, é a chave do aparelho.
 */
export async function storedMemory(
  page: Page,
  scope: 'root' | 'tv' | 'treino' | 'pc' = 'root',
): Promise<Record<string, unknown> | null> {
  return page.evaluate((app) => {
    const own = Object.keys(localStorage).find(
      (key) => key.startsWith('uniover.install-hint.v2.') && key.endsWith(`.${app}`),
    );
    const device = app === 'root' ? 'uniover.install-hint.v1' : `uniover.install-hint.v1.${app}`;
    const raw = localStorage.getItem(own ?? device);
    return raw ? JSON.parse(raw) : null;
  }, scope);
}
