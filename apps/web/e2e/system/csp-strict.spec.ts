// Este spec usa o `test` do Playwright de propósito, e não o de `../fixtures`: aquele tolera, no WebKit, o par de ruído
// do `<select>` e a folha em linha que a ferramenta injeta no print. Aqui nenhuma violação é tolerada, e por isso a
// página nunca é fotografada: no WebKit, cada `page.screenshot` faz o próprio Playwright injetar um `<style>` sem nonce,
// e a CSP o barra com "Refused to apply a stylesheet ..." (`style-src-elem inline`, sem alvo nem arquivo). Medido contra
// o build de produção: sem print, zero violações em todas as telas abaixo; com print, exatamente uma por print.
// O aviso do WebKit sobre o cabeçalho que só relata (WEBKIT_REPORT_ONLY_NOTICE) não é violação e fica fora da conta.
import { createHash } from 'node:crypto';
import { Page } from '@playwright/test';
import { test as base, expect } from '@playwright/test';
import { mockIdentityApi } from '../auth/identity-mock';
import { WEBKIT_REPORT_ONLY_NOTICE } from '../fixtures';
import { mockTvApi, installFakeEventSource } from '../tv/tv-mock';
import { mockAuditApi } from '../settings/audit-mock';
import { mockPcApi } from '../pc/pc-mock';
import { openTraining, startTraining } from '../training/support/training-pages';

const test = base.extend<{ violations: string[] }>({
  violations: [
    async ({ page, browserName }, use) => {
      const found: string[] = [];
      await page.exposeFunction('__reportStrictCsp', (detail: string) => found.push(detail));
      await page.addInitScript(() => {
        document.addEventListener('securitypolicyviolation', (event) => {
          const target = event.target instanceof Element ? event.target.tagName : '';
          (window as unknown as { __reportStrictCsp(detail: string): void }).__reportStrictCsp(
            `${event.violatedDirective} ${event.blockedURI} ${event.sample} ${target} ${event.sourceFile}:${event.lineNumber}`,
          );
        });
      });
      page.on('console', (message) => {
        const text = message.text();
        if (browserName === 'webkit' && WEBKIT_REPORT_ONLY_NOTICE.test(text)) return;
        if (/Content Security Policy|Refused to (apply|execute|load)/i.test(text)) {
          found.push(`console: ${text}`);
        }
      });
      await use(found);
    },
    { auto: true },
  ],
});

test.use({ serviceWorkers: 'block', locale: 'pt-BR' });

/** Folha de estilo declarada e não aplicada (sem `sheet`, ou ainda em `media="print"`) é estilo faltando em silêncio. */
async function expectEveryStylesheetApplied(page: Page): Promise<void> {
  const unapplied = await page.evaluate(() =>
    Array.from(document.querySelectorAll<HTMLLinkElement>('link[rel~="stylesheet"]'))
      .filter((link) => !link.sheet || (link.media !== '' && link.media !== 'all'))
      .map((link) => `${link.href} media=${link.media}`),
  );
  expect(unapplied, 'folhas de estilo não aplicadas').toEqual([]);
}

const TRAINING_ROUTES = ['/treino/rotinas', '/treino/progresso', '/treino/corpo'];

test('CSP estrita: uma violação de verdade conta, inclusive a da política que só relata', async ({
  page,
  violations,
}) => {
  await page.goto('/entrar');
  await page.waitForLoadState('networkidle');
  expect(violations, 'violações de CSP').toEqual([]);

  await page.evaluate(() => {
    const style = document.createElement('style');
    style.textContent = 'body { outline: 0 }';
    document.head.append(style);
    document.createElement('div').innerHTML = '<b>texto</b>';
  });
  await expect.poll(() => violations.join('\n')).toMatch(/^style-src-elem inline/m);
  await expect.poll(() => violations.join('\n')).toMatch(/^require-trusted-types-for /m);
});

test('CSP estrita: script em linha só o mapa de importações da página, pelo hash do texto', async ({
  page,
  violations,
}) => {
  const response = await page.goto('/entrar');
  await page.waitForLoadState('networkidle');
  expect(violations, 'violações de CSP').toEqual([]);

  const inline = [
    ...(await response!.text()).matchAll(/<script(?![^>]*\ssrc=)[^>]*>(.*?)<\/script>/gs),
  ];
  const hashes = inline.map(
    ([, text]) => `'sha256-${createHash('sha256').update(text).digest('base64')}'`,
  );
  const policy = response!.headers()['content-security-policy'];
  expect(/script-src ([^;]*);/.exec(policy)?.[1].split(' ')).toEqual(["'self'", ...hashes]);

  await page.evaluate(() => {
    const script = document.createElement('script');
    script.textContent = 'window.name = "ran"';
    document.head.append(script);
  });
  await expect.poll(() => violations.join('\n')).toMatch(/^script-src-elem inline/m);
  expect(await page.evaluate(() => window.name)).toBe('');
});

test.describe('CSP estrita: nenhuma violação de estilo nas telas lazy', () => {
  for (const route of TRAINING_ROUTES) {
    test(`Treino ${route}`, async ({ page, context, violations }) => {
      await startTraining(context, page);
      await openTraining(page, route);
      // Dá tempo às folhas adiadas e aos estilos de componente carregarem antes de conferir.
      await page.waitForLoadState('networkidle');
      await expectEveryStylesheetApplied(page);
      expect(violations, 'violações de CSP').toEqual([]);
    });
  }

  test('Ajustes: auditoria, com a folha de filtros aberta', async ({
    page,
    context,
    violations,
  }) => {
    const identity = await mockIdentityApi(context);
    identity.loggedIn = true;
    await mockTvApi(context, identity);
    await mockAuditApi(context, identity);
    await installFakeEventSource(page);
    await page.goto('/ajustes/auditoria');
    await expect(page.getByRole('heading', { level: 1, name: 'Atividades' })).toBeVisible();
    await page.getByRole('button', { name: /filtr/i }).first().click();
    await page.waitForLoadState('networkidle');
    await expectEveryStylesheetApplied(page);
    expect(violations, 'violações de CSP').toEqual([]);
  });

  test('PC: as folhas de ajustes e de atalhos e a aba Atalhos, sem folha em linha', async ({
    page,
    context,
    violations,
  }) => {
    const identity = await mockIdentityApi(context);
    identity.loggedIn = true;
    await mockPcApi(context, identity);
    await mockTvApi(context, identity);
    await installFakeEventSource(page);
    await page.goto('/pc');
    await expect(page.getByRole('status').filter({ hasText: 'Conectado' })).toBeVisible();

    // A folha nasce em tempo de execução (`@if` + `showModal`): os estilos do componente passam pelo mesmo nonce.
    await page.getByRole('button', { name: 'Ajustes do touchpad' }).click();
    const sheet = page.getByRole('dialog', { name: 'Ajustes' });
    await expect(sheet).toBeVisible();
    await sheet.getByRole('slider', { name: 'Sensibilidade' }).fill('6');
    // O raio do canto vem do confirm-sheet.css: só existe se o <style> do componente foi aceito pela CSP.
    expect(await sheet.evaluate((dialog) => getComputedStyle(dialog).borderTopLeftRadius)).not.toBe(
      '0px',
    );
    await sheet.getByRole('button', { name: 'Fechar', exact: true }).click();
    await expect(sheet).toHaveCount(0);

    // A folha de atalhos também nasce em tempo de execução, com os estilos dela e os da folha de confirmação.
    await page.getByRole('button', { name: 'Atalhos', exact: true }).first().click();
    const shortcuts = page.getByRole('dialog', { name: 'Atalhos' });
    await expect(shortcuts).toBeVisible();
    expect(
      await shortcuts.evaluate((dialog) => getComputedStyle(dialog).borderTopLeftRadius),
    ).not.toBe('0px');
    expect(
      await shortcuts
        .locator('[data-shortcut="copy"]')
        .first()
        .evaluate((cell) => getComputedStyle(cell).borderTopLeftRadius),
    ).not.toBe('0px');
    await shortcuts.getByRole('button', { name: 'Fechar', exact: true }).click();
    await expect(shortcuts).toHaveCount(0);

    await page.goto('/pc/atalhos');
    await expect(page).toHaveURL(/\/pc\/atalhos$/);
    await expect(page.locator('[data-shortcut="copy"]').first()).toBeVisible();
    await page.waitForLoadState('networkidle');
    await expectEveryStylesheetApplied(page);
    expect(violations, 'violações de CSP').toEqual([]);
  });
});
