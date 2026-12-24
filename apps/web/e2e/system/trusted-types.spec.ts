import { test as plain } from '@playwright/test';
import { mockIdentityApi, newQrServer } from '../auth/identity-mock';
import { expect, test, waitForServiceWorkerControl } from '../fixtures';
import { expectChartDrawn, openProgress, startProgress } from '../training/progress-support';
import { openTraining, startTraining, waitForCatalog } from '../training/support/training-pages';

/**
 * Trusted Types no modo que barra (ADR 0014): o cookie pede ao servidor de teste as diretivas na política principal. O
 * `test` de `../fixtures` escuta as violações de CSP e falha com qualquer uma, então cada teste só precisa levar a tela
 * até o ponto em que a biblioteca trabalhou.
 */
const ENFORCE = {
  cookies: [
    {
      name: 'trusted-types',
      value: 'enforce',
      domain: 'localhost',
      path: '/',
      expires: -1,
      httpOnly: false,
      secure: false,
      sameSite: 'Lax' as const,
    },
  ],
  origins: [],
};
const DIRECTIVES = "require-trusted-types-for 'script'; trusted-types angular uniover#sw";

plain.describe('Trusted Types: o que o servidor de teste declara', () => {
  plain.use({ serviceWorkers: 'block' });

  plain('por padrão só relata, e a política principal não muda', async ({ page }) => {
    const headers = (await page.goto('/entrar'))!.headers();

    expect(headers['content-security-policy-report-only']).toBe(DIRECTIVES);
    expect(headers['content-security-policy']).not.toContain('trusted-types');
  });

  plain.describe('com o cookie', () => {
    plain.use({ storageState: ENFORCE });

    plain('barra um texto comum onde se espera HTML', async ({ page }) => {
      const headers = (await page.goto('/entrar'))!.headers();
      expect(headers['content-security-policy']).toContain(`; ${DIRECTIVES}`);
      expect(headers['content-security-policy-report-only']).toBeUndefined();

      const outcome = await page.evaluate(() => {
        if (!('trustedTypes' in window)) return 'sem suporte';
        try {
          document.createElement('div').innerHTML = '<b>texto</b>';
          return 'aceito';
        } catch (error) {
          return (error as Error).name;
        }
      });

      plain.skip(outcome === 'sem suporte', 'navegador sem Trusted Types');
      expect(outcome).toBe('TypeError');
    });
  });
});

test.describe('Trusted Types no modo que só relata: o aviso do WebKit sobre o cabeçalho', () => {
  test.use({ serviceWorkers: 'block' });

  test('passa sozinho, e uma violação de verdade continua contando', async ({
    page,
    cspViolations,
    browserName,
  }) => {
    test.skip(browserName !== 'webkit', 'só o WebKit escreve este aviso');
    const notice = page.waitForEvent('console', (message) =>
      message.text().includes(`'${DIRECTIVES}' was delivered in report-only mode`),
    );
    await page.goto('/entrar');
    const text = (await notice).text();
    expect(cspViolations).toEqual([]);

    // O mesmo aviso sobre outra política não é o tolerado.
    const other = text.replace(DIRECTIVES, "script-src 'self'");
    await page.evaluate((line) => console.error(line), other);
    await expect.poll(() => cspViolations).toEqual([other]);
    cspViolations.length = 0;

    await page.evaluate(() => {
      const script = document.createElement('script');
      script.textContent = 'void 0';
      document.body.append(script);
    });
    await expect.poll(() => cspViolations.join('\n')).toMatch(/^script-src\S* inline/m);
    await expect.poll(() => cspViolations.join('\n')).toContain('Refused to execute');
    cspViolations.length = 0; // esperado: não deve derrubar o teste
  });
});

test.describe('Trusted Types no modo que barra: nenhuma violação', () => {
  test.use({ storageState: ENFORCE, timezoneId: 'America/Sao_Paulo', locale: 'pt-BR' });

  test.describe('telas', () => {
    // A API é simulada pelas rotas do Playwright, que não enxergam o que passa pelo service worker.
    test.use({ serviceWorkers: 'block' });

    test('casca do app', async ({ page, context }) => {
      const identity = await mockIdentityApi(context);
      identity.loggedIn = true;

      await page.goto('/');

      await expect(page.locator('app-root main').first()).toBeVisible();
      await page.waitForLoadState('networkidle');
    });

    test('gráfico do Treino (uPlot)', async ({ page, context }) => {
      await startProgress(context, page);
      await openProgress(page);

      await expectChartDrawn(page);
    });

    test('lista lida do banco local (Dexie)', async ({ page, context }) => {
      await startTraining(context, page);
      await openTraining(page, '/treino/exercicios');

      await waitForCatalog(page);
    });

    test.describe('no computador', () => {
      test.use({
        userAgent:
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
        viewport: { width: 1280, height: 800 },
        isMobile: false,
        hasTouch: false,
      });

      test('QR da tela de entrar (uqr)', async ({ page, context }) => {
        await mockIdentityApi(context, { qr: newQrServer() });

        await page.goto('/entrar');

        const code = page.getByRole('img', { name: 'QR para entrar pelo celular' });
        await expect(code.locator('path')).toHaveAttribute('d', /^M\d+ \d+h\d+v1h-\d+z/);
      });
    });
  });

  test('o service worker registra e controla a página depois de recarregar', async ({ page }) => {
    await page.goto('/entrar');
    await waitForServiceWorkerControl(page);

    const reloaded = await page.reload();

    expect(reloaded!.fromServiceWorker()).toBe(true);
    // A página guardada pelo worker também veio no modo que barra.
    expect(reloaded!.headers()['content-security-policy']).toContain(DIRECTIVES);
    const script = await page.evaluate(() => navigator.serviceWorker.controller?.scriptURL);
    expect(new URL(script!).pathname).toBe('/sw.js');
  });
});
