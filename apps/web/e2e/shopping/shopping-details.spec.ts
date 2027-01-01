import { Page } from '@playwright/test';
import { mockFamilyApi } from '../family/family-mock';
import {
  OWNER,
  add,
  entryField,
  expect,
  expectNoA11yViolations,
  expectNoHorizontalScroll,
  identity,
  openList,
  shopping,
  shot,
  smallTargets,
  settle,
  synced,
  test,
} from './shopping-helpers';

test.describe('Compras: Detalhes', () => {
  test('"Compartilhar" abre "Convidar" da Família com a lista escolhida', async ({
    context,
    page,
  }) => {
    await mockFamilyApi(context, identity);
    await page.setViewportSize({ width: 360, height: 740 });
    await page.goto('/compras/detalhes');
    await page.getByRole('link', { name: 'Compartilhar' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Convidar' })).toBeVisible();
    await expect(page.getByRole('switch', { name: 'Lista de compras' })).toBeChecked();
    await expect(page.getByRole('switch', { checked: true })).toHaveCount(1);
  });

  test('quem recebeu a lista não tem como passá-la adiante', async ({ page }) => {
    shopping.group = { ...shopping.group, isOwner: false };
    await page.goto('/compras/detalhes');
    await expect(page.locator('.members .ui-row')).toHaveText([/Família/]);
    await expect(page.getByRole('link', { name: 'Compartilhar' })).toHaveCount(0);
  });

  test('o link do convite leva para dentro das Compras', async ({ page }) => {
    shopping.invites.push('convite-valido-000000000000000000');
    await page.goto('/compras/convite#convite-valido-000000000000000000');
    await expect(page).toHaveURL(/\/compras$/);
  });

  test('quem abre o link sem ter entrado passa pelo login e entra no grupo com o mesmo convite', async ({
    page,
  }) => {
    identity.loggedIn = false;
    const token = 'convite-de-quem-nao-entrou-000000000';
    shopping.invites.push(token);
    const accepted: string[] = [];
    page.on('request', (request) => {
      if (request.url().endsWith('/group/invites/accept')) {
        accepted.push((request.postDataJSON() as { token: string }).token);
      }
    });

    // Todo endereço por que a aba passa: só o link colado leva o segredo.
    const visited: string[] = [];
    page.on('framenavigated', (frame) => {
      if (frame === page.mainFrame()) visited.push(frame.url());
    });

    await page.goto(`/compras/convite#${token}`);
    await expect(page).toHaveURL(/\/entrar/);
    expect(page.url()).not.toContain(token);
    expect(new URL(page.url()).searchParams.get('next')).toBe('/compras/convite');
    await page.getByLabel('E-mail').fill(OWNER.email);
    await page.getByLabel('Senha', { exact: true }).fill(OWNER.password);
    await page.getByRole('button', { name: 'Entrar', exact: true }).click();

    await expect(page).toHaveURL(/\/compras$/);
    expect(accepted).toEqual([token]);
    expect(page.url()).not.toContain(token);
    // O navegador anuncia o link colado (às vezes duas vezes) antes de a tela o limpar; daí em diante, nenhum o leva.
    const cleaned = visited.findIndex((url) => !url.includes(token));
    expect(cleaned).toBeGreaterThan(0);
    expect(
      visited.slice(0, cleaned).every((url) => url.endsWith(`/compras/convite#${token}`)),
    ).toBe(true);
    expect(visited.slice(cleaned).filter((url) => url.includes(token))).toEqual([]);
    expect(await page.evaluate(() => JSON.stringify(sessionStorage))).not.toContain(token);
    expect(await page.evaluate(() => location.hash)).toBe('');
  });
});

/**
 * Teclado virtual simulado: o Playwright não abre teclado, então a página ganha um `visualViewport` falso, cuja altura
 * é a da janela menos o que o teclado cobre (é como o Safari do iPhone informa o teclado: a janela não encolhe).
 */
const KEYBOARD = 300;

test('no mercado, com o teclado aberto, o campo e as sugestões ficam inteiros acima dele', async ({
  page,
}, testInfo) => {
  await page.addInitScript(() => {
    let covered = 0;
    const target = new EventTarget();
    Object.defineProperties(target, {
      height: { get: () => window.innerHeight - covered },
      offsetTop: { value: 0 },
    });
    Object.defineProperty(window, 'visualViewport', { value: target, configurable: true });
    (window as unknown as Record<string, unknown>)['__cover'] = (px: number) => {
      covered = px;
      target.dispatchEvent(new Event('resize'));
    };
  });
  shopping.advice = {
    available: true,
    reason: null,
    bestDay: '2026-11-14',
    free: { salaryKnown: true, freeCents: 84250 },
  };
  await openList(page);
  for (const name of ['Leite', 'Pão', 'Banana', 'Feijão', 'Café']) await add(page, name);
  await synced(page);
  await page.goto('/compras/mercado');
  await page.getByRole('button', { name: /^Usar a Lista/ }).click();
  await pick(page, 'Banana').click();
  await put(page, 'arroz 2x 12,90');
  await synced(page);
  await expect(page.locator('.cart li.row')).toHaveCount(2);
  await expect(page.locator('.total strong')).toContainText('25,80');

  await entryField(page).focus();
  await entryField(page).fill('lei');
  await page.evaluate(
    (px) => (window as never as { __cover(px: number): void }).__cover(px),
    KEYBOARD,
  );
  await expect
    .poll(() =>
      page.evaluate(() =>
        getComputedStyle(document.documentElement).getPropertyValue('--kb-inset'),
      ),
    )
    .toBe(`${KEYBOARD}px`);

  const viewport = page.viewportSize()!;
  const keyboardTop = viewport.height - KEYBOARD;
  for (const target of [
    page.locator('form.ui-action-bar'),
    entryField(page),
    page.getByRole('button', { name: 'Adicionar', exact: true }),
    page.locator('.chips').getByRole('button', { name: 'Leite', exact: true }),
  ]) {
    const box = (await target.boundingBox())!;
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.y + box.height).toBeLessThanOrEqual(keyboardTop + 0.5);
  }
  await expectNoHorizontalScroll(page);
  await shot(page, testInfo, 'mercado');
});

test.describe('Compras: voltar ao app', () => {
  /** O app volta do segundo plano: a página fica oculta e depois à vista de novo, como o navegador faz. */
  const comeBack = (page: Page) =>
    page.evaluate(() => {
      const set = (value: string) => {
        Object.defineProperty(document, 'visibilityState', { value, configurable: true });
        document.dispatchEvent(new Event('visibilitychange'));
      };
      set('hidden');
      set('visible');
    });

  test('a lista segue na tela e o envio que cai na volta é refeito em silêncio, sem pedir para tentar de novo', async ({
    context,
    page,
  }) => {
    await openList(page);
    await add(page, 'Leite');
    await synced(page);

    // Sem sinal, a pessoa põe mais um item e fecha o app; o sinal volta enquanto ele está em segundo plano.
    await context.setOffline(true);
    identity.offline = true;
    await add(page, 'Pão');
    await expect(page.getByText('Sem sinal')).toBeVisible();

    // O primeiro envio depois da volta sai numa conexão que o sistema já derrubou.
    let dropped = 0;
    await page.route('**/api/v1/shopping/operations', (route) => {
      if (route.request().method() === 'POST' && dropped === 0) {
        dropped++;
        return route.abort('internetdisconnected');
      }
      return route.fallback();
    });
    // Guarda se o botão de tentar de novo chegou a aparecer, nem que por um instante.
    await page.evaluate(() => {
      const win = window as unknown as Record<string, unknown>;
      win['sawRetry'] = false;
      new MutationObserver(() => {
        if (document.body.textContent?.includes('Tentar Enviar de Novo')) win['sawRetry'] = true;
      }).observe(document.body, { childList: true, subtree: true, characterData: true });
    });

    await comeBack(page);
    identity.offline = false;
    await context.setOffline(false);

    await expect.poll(() => dropped).toBe(1);
    await expect(page.locator('.ui-row-title', { hasText: 'Leite' })).toBeVisible();
    await expect(page.locator('.ui-row-title', { hasText: 'Pão' })).toBeVisible();
    await expect(page.locator('.sync')).toBeEmpty({ timeout: 15_000 });
    expect(
      await page.evaluate(() => (window as unknown as Record<string, unknown>)['sawRetry']),
    ).toBe(false);
    expect(shopping.rows('product').map((row) => row.payload['name'])).toContain('Pão');
  });
});
