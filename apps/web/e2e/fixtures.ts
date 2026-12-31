import { expect, test as base, Page } from '@playwright/test';

// Páginas cujo registro de violações está silenciado (ver `screenshot`).
const muted = new WeakSet<Page>();

// Até quando, depois de um print, ainda se descarta a folha em linha que a ferramenta injetou. O aviso do navegador
// chega por um caminho diferente do da resposta do print e, num executor lento, pode desembarcar depois dela.
const toolStyleUntil = new WeakMap<Page, number>();
const TOOL_STYLE_GRACE_MS = 1500;
const TOOL_STYLE_EVENT = /^style-src-elem inline\b/;
const TOOL_STYLE_CONSOLE = /stylesheet|style-src/i;

/**
 * O WebKit (projeto `iphone-12`) escreve por dentro de todo `<select>` um `style` em linha próprio, e a CSP o barra:
 * o evento `style-src-attr` chega com o próprio `<select>` como alvo e, junto, o console registra "Refused to apply a
 * stylesheet" (sem dizer de quem). Provado fora do app: uma página estática, sem Angular nem código nosso, só com um
 * `<select>` e esta mesma CSP, gera exatamente esse par no WebKit e nenhum no Chromium; sem `<select>` não gera nada.
 * Nenhum `<select>` do app tem atributo `style`. É ruído do motor, não do app, e nada do app deixa de ser aplicado.
 * O alvo do evento identifica a origem; a mensagem do console, que não tem alvo, só é tolerada na mesma quantidade
 * de eventos assim (um por `<select>`), conferida no fim do teste.
 */
const WEBKIT_SELECT_CONSOLE =
  /^Refused to apply a stylesheet because its hash, its nonce, or 'unsafe-inline'/;

/**
 * O WebKit avisa, uma vez por página, que a política de Trusted Types só relata e não diz para onde. É um aviso sobre o
 * cabeçalho (`TRUSTED_TYPES` em `server/app-server.mjs`), não uma violação: sem `report-to` o WebKit continua disparando o
 * evento de cada violação, que é o que a telemetria do app escuta. Só este texto exato, com esta política, passa.
 */
export const WEBKIT_REPORT_ONLY_NOTICE =
  /^The Content Security Policy 'require-trusted-types-for 'script'; trusted-types angular uniover#sw' was delivered in report-only mode, but does not specify a 'report-to'; the policy will have no effect\. Please either add a 'report-to' directive, or deliver the policy via the 'Content-Security-Policy' header\.$/;

function lateToolStyle(page: Page, pattern: RegExp, detail: string): boolean {
  return pattern.test(detail) && Date.now() < (toolStyleUntil.get(page) ?? 0);
}

/**
 * Chaves onde o app guarda a escolha de "Não Mostrar de Novo" da folha do atalho na tela de início: uma por app
 * (a raiz e cada módulo com manifest próprio).
 */
const INSTALL_HINT_KEYS = ['', '.tv', '.treino', '.pc'].map(
  (suffix) => `uniover.install-hint.v1${suffix}`,
);

/**
 * Todo teste falha se a página violar a CSP, online ou offline. Escuta o evento do navegador e as mensagens
 * de console (o WebKit nem sempre dispara o evento para tudo que bloqueia).
 */
export const test = base.extend<{
  cspViolations: string[];
  installHintSilenced: boolean;
  _silenceInstallHint: void;
  toursSilenced: boolean;
  _silenceTours: void;
}>({
  /**
   * A folha "Atalho na Tela de Início" abre sozinha ~3 s depois da tela pronta num celular (e o projeto `iphone-12`
   * tem agente de iPhone), tornando a página inerte no meio de qualquer teste. Por padrão todo teste começa com
   * "Não Mostrar de Novo" já escolhido; quem testa a dica desliga com `test.use({ installHintSilenced: false })`.
   */
  installHintSilenced: [true, { option: true }],
  _silenceInstallHint: [
    async ({ context, installHintSilenced }, use) => {
      if (installHintSilenced) {
        // No contexto (e não na página): uma segunda aba aberta pelo teste também nasce silenciada.
        await context.addInitScript((keys) => {
          try {
            for (const key of keys) localStorage.setItem(key, JSON.stringify({ never: true }));
          } catch {
            // Sem armazenamento: a dica também não se lembra de nada, mas aí nada a silenciar.
          }
        }, INSTALL_HINT_KEYS);
      }
      await use(undefined);
    },
    { auto: true },
  ],
  /**
   * O tour de uma tela abre sozinho na primeira visita e cobre os controles. Por padrão toda conta já o viu: quem lê a marca
   * de um tour que ainda não existe recebe uma de tour terminado. Quem testa o tour usa `test.use({ toursSilenced: false })`.
   */
  toursSilenced: [true, { option: true }],
  _silenceTours: [
    async ({ context, toursSilenced }, use) => {
      if (toursSilenced) {
        await context.addInitScript(() => {
          const read = Storage.prototype.getItem;
          Storage.prototype.getItem = function (key: string) {
            const value = read.call(this, key);
            if (value !== null || !String(key).startsWith('uniover.tour.')) return value;
            return JSON.stringify({ startedAt: '2026-01-01', doneAt: '2026-01-01' });
          };
        });
      }
      await use(undefined);
    },
    { auto: true },
  ],
  cspViolations: [
    async ({ page, browserName }, use) => {
      const violations: string[] = [];
      // Só no WebKit: o par do `<select>` (WEBKIT_SELECT_CONSOLE) e o aviso do cabeçalho (WEBKIT_REPORT_ONLY_NOTICE).
      // No Chromium nada é tolerado.
      const webkit = browserName === 'webkit';
      let selectEvents = 0;
      const selectConsole: string[] = [];
      await page.exposeFunction('__reportCsp', (detail: string) => {
        if (muted.has(page) || lateToolStyle(page, TOOL_STYLE_EVENT, detail)) return;
        violations.push(detail);
      });
      await page.exposeFunction('__reportSelectStyle', () => {
        if (!muted.has(page)) selectEvents++;
      });
      await page.addInitScript((tolerate) => {
        document.addEventListener('securitypolicyviolation', (event) => {
          const target = event.target;
          if (
            tolerate &&
            event.violatedDirective === 'style-src-attr' &&
            target instanceof HTMLSelectElement &&
            !target.hasAttribute('style')
          ) {
            (window as unknown as { __reportSelectStyle(): void }).__reportSelectStyle();
            return;
          }
          (window as unknown as { __reportCsp(detail: string): void }).__reportCsp(
            `${event.violatedDirective} ${event.blockedURI} ${event.sample} ${event.sourceFile}:${event.lineNumber}`,
          );
        });
      }, webkit);
      page.on('console', (message) => {
        if (muted.has(page)) return;
        const text = message.text();
        if (/Content Security Policy|Refused to (apply|execute|load)/i.test(text)) {
          if (lateToolStyle(page, TOOL_STYLE_CONSOLE, text)) return;
          if (webkit && WEBKIT_REPORT_ONLY_NOTICE.test(text)) return;
          if (webkit && WEBKIT_SELECT_CONSOLE.test(text)) selectConsole.push(text);
          else violations.push(text);
        }
      });
      await use(violations);
      // A mensagem do console não tem alvo: o que passar da quantidade de `<select>` que o evento identificou é violação.
      violations.push(...selectConsole.slice(selectEvents));
      expect(violations, 'violações de CSP').toEqual([]);
    },
    { auto: true },
  ],
});

export { expect };

export async function expectNoHorizontalScroll(page: Page): Promise<void> {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

/** Espera o service worker estar instalado e controlando a página (a casca já está em cache). */
export async function waitForServiceWorkerControl(page: Page): Promise<void> {
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller) {
      await new Promise<void>((resolve) =>
        navigator.serviceWorker.addEventListener('controllerchange', () => resolve(), {
          once: true,
        }),
      );
    }
  });
}

/**
 * Print da tela. No WebKit o Playwright injeta uma folha de estilo em linha para tirar o print, e a CSP a
 * bloqueia: isso é da ferramenta, não do app. Durante o print o registro de violações fica silenciado; logo depois,
 * por uma janela curta, só se descarta o aviso dessa folha em linha (qualquer outra violação continua valendo).
 */
export async function screenshot(
  page: Page,
  path: string | undefined,
  options: Omit<NonNullable<Parameters<Page['screenshot']>[0]>, 'path'> = {},
): Promise<Buffer> {
  muted.add(page);
  let picture: Buffer;
  try {
    picture = await page.screenshot({ path, ...options });
    await page.evaluate(() => undefined); // deixa chegarem as mensagens pendentes antes de voltar a registrar
  } finally {
    muted.delete(page);
    toolStyleUntil.set(page, Date.now() + TOOL_STYLE_GRACE_MS);
  }
  return picture;
}
