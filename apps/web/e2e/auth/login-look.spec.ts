import { Locator, Page } from '@playwright/test';
import { expect, expectNoHorizontalScroll, test } from '../fixtures';
import { mockIdentityApi, newQrServer } from './identity-mock';

// A API é simulada pelas rotas do Playwright, que não enxergam o que passa pelo service worker.
test.use({ serviceWorkers: 'block' });

const email = (page: Page) => page.getByLabel('E-mail');
const password = (page: Page) => page.getByLabel('Senha', { exact: true });
const submit = (page: Page) => page.getByRole('button', { name: 'Entrar', exact: true });

async function openLogin(page: Page) {
  await page.goto('/entrar');
  await expect(email(page)).toBeVisible();
}

async function middle(locator: Locator): Promise<number> {
  const box = (await locator.boundingBox())!;
  return box.y + box.height / 2;
}

test.describe('tela de entrada: aparência', () => {
  test.beforeEach(async ({ context }) => {
    await mockIdentityApi(context);
  });

  test('o título "Entrar" existe só para o leitor de tela', async ({ page }) => {
    await openLogin(page);
    const heading = page.getByRole('heading', { level: 1, name: 'Entrar' });
    await expect(heading).toHaveCount(1);
    const box = (await heading.boundingBox())!;
    expect(box.height).toBeLessThanOrEqual(1);
    expect(box.width).toBeLessThanOrEqual(1);
  });

  test('o rótulo fica dentro do campo vazio e sobe para a borda com foco ou texto', async ({
    page,
  }) => {
    await openLogin(page);
    const label = page.locator('label[for="login-email"]');
    const field = email(page);
    const box = (await field.boundingBox())!;
    const rest = await middle(label);
    expect(rest).toBeGreaterThan(box.y + 8);
    expect(rest).toBeLessThan(box.y + box.height - 8);
    const restHeight = (await label.boundingBox())!.height;

    await field.focus();
    await expect.poll(async () => Math.abs((await middle(label)) - box.y)).toBeLessThan(3);
    expect((await label.boundingBox())!.height).toBeLessThan(restHeight * 0.8);

    // Com texto, continua em cima depois de perder o foco.
    await field.fill('ana@example.com');
    await password(page).focus();
    await expect.poll(async () => Math.abs((await middle(label)) - box.y)).toBeLessThan(3);
    // O da senha, vazio, também subiu (foco), e o do e-mail não voltou para dentro.
    const passwordBox = (await password(page).boundingBox())!;
    await expect
      .poll(async () =>
        Math.abs((await middle(page.locator('label[for="login-password"]'))) - passwordBox.y),
      )
      .toBeLessThan(3);

    // Borda do contorno na cor do acento quando em foco, com 2 px.
    const accent = await password(page).evaluate((input) => {
      const probe = document.createElement('span');
      probe.style.color = 'var(--a-accent)';
      input.parentElement!.append(probe);
      const color = getComputedStyle(probe).color;
      probe.remove();
      return color;
    });
    // A cor da borda anda em transição: lida uma vez só, pode vir do meio dela.
    await expect
      .poll(() =>
        password(page).evaluate((input) => {
          const style = getComputedStyle(input);
          return { color: style.borderTopColor, width: style.borderTopWidth };
        }),
      )
      .toEqual({ color: accent, width: '2px' });
  });

  test('o rótulo anda em 200 ms com a curva de saída, para no movimento reduzido e tem a regra de autopreenchimento que sobe o rótulo', async ({
    page,
  }) => {
    await openLogin(page);
    const label = page.locator('label[for="login-email"]');
    const motion = () =>
      label.evaluate((node) => {
        const style = getComputedStyle(node);
        return { duration: style.transitionDuration, easing: style.transitionTimingFunction };
      });
    const moving = await motion();
    expect(moving.duration.split(', ')[0]).toBe('0.2s');
    expect(moving.easing.startsWith('cubic-bezier(0, 0, 0.2, 1)')).toBe(true);

    await page.emulateMedia({ reducedMotion: 'reduce' });
    await expect.poll(async () => (await motion()).duration.split(', ')[0]).toBe('0s');

    // O navegador não deixa simular o autopreenchimento: confere que a folha de estilos tem a regra que sobe o rótulo.
    const autofillLifts = await page.evaluate(() =>
      [...document.styleSheets].some((sheet) =>
        [...sheet.cssRules].some(
          (rule) =>
            rule instanceof CSSStyleRule &&
            /autofill/.test(rule.selectorText) &&
            /label/.test(rule.selectorText) &&
            rule.style.transform !== '',
        ),
      ),
    );
    expect(autofillLifts).toBe(true);
  });

  test('em janela de paisagem curta o botão de tema não cobre o cartão', async ({ page }) => {
    for (const size of [
      { width: 560, height: 400 },
      { width: 640, height: 360 },
      { width: 900, height: 500 },
    ]) {
      await page.setViewportSize(size);
      await openLogin(page);
      const toggle = (await page.getByRole('button', { name: /Usar tema/ }).boundingBox())!;
      const card = (await page.locator('app-auth-layout .card').boundingBox())!;
      const apart =
        toggle.y + toggle.height <= card.y ||
        toggle.x + toggle.width <= card.x ||
        card.x + card.width <= toggle.x;
      expect(apart, `${size.width}x${size.height}`).toBe(true);
    }
  });

  test('o botão de tema troca claro e escuro e a escolha volta depois de recarregar', async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme: 'light' });
    await openLogin(page);
    const dark = page.getByRole('button', { name: 'Usar tema escuro' });
    await expect(dark).toBeVisible();
    const box = (await dark.boundingBox())!;
    expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
    await dark.click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    const light = page.getByRole('button', { name: 'Usar tema claro' });
    await expect(light).toBeVisible();

    await page.reload();
    await expect(email(page)).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await light.click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await expectNoHorizontalScroll(page);
  });

  test('a pílula do tema acompanha o arrasto e fica no lado onde é solta', async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'light' });
    await openLogin(page);
    const track = page.locator('app-theme-toggle .slide-switch');
    const box = (await track.boundingBox())!;
    const y = box.y + box.height / 2;

    await page.mouse.move(box.x + box.width * 0.25, y);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.5, y, { steps: 4 });
    await expect(track).toHaveClass(/dragging/);
    await page.mouse.move(box.x + box.width * 0.75, y, { steps: 4 });
    await page.mouse.up();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await expect(page.getByRole('button', { name: 'Usar tema claro' })).toBeVisible();
    await expect(track).not.toHaveClass(/dragging/);
  });

  test('as cores do sistema acompanham o fundo ao trocar o tema e durante a abertura', async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme: 'light' });
    await openLogin(page);
    const colors = () =>
      page.evaluate(() => ({
        theme: document.documentElement.getAttribute('data-theme'),
        scheme: document.querySelector('meta[name="color-scheme"]')?.getAttribute('content'),
        bar: Array.from(
          document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]'),
        ).find((meta) => !meta.media || matchMedia(meta.media).matches)?.content,
        background: getComputedStyle(document.documentElement).backgroundColor,
      }));
    const light = {
      theme: 'light',
      scheme: 'light',
      bar: '#f2f5f1',
      background: 'rgb(242, 245, 241)',
    };
    const dark = {
      theme: 'dark',
      scheme: 'dark',
      bar: '#101512',
      background: 'rgb(16, 21, 18)',
    };
    // Sem o Angular, o esqueleto e as metas já devem seguir a escolha salva.
    const mainScript = /\/main-[^/]+\.js$/;
    const expectBootColors = async (expected: typeof light) => {
      await page.route(mainScript, (route) => route.abort());
      await page.reload();
      await expect(page.locator('html')).toHaveAttribute('data-boot-chosen', '');
      expect(await colors()).toEqual(expected);
      await page.unroute(mainScript);
    };
    expect(await colors()).toEqual(light);
    await page.getByRole('button', { name: 'Usar tema escuro' }).click();
    expect(await colors()).toEqual(dark);
    await expectBootColors(dark);

    await openLogin(page);
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.getByRole('button', { name: 'Usar tema claro' }).click();
    expect(await colors()).toEqual(light);
    await expectBootColors(light);
  });

  test('"Criar Conta" e "Continuar com Google" só avisam que estão a caminho, sem nenhuma requisição', async ({
    page,
  }) => {
    const requests: string[] = [];
    page.on('request', (request) => requests.push(request.url()));
    await openLogin(page);
    const google = page.getByRole('button', { name: 'Continuar com Google' });
    const signUp = page.getByRole('button', { name: 'Criar Conta' });
    for (const control of [google, signUp]) {
      const box = (await control.boundingBox())!;
      expect(box.height).toBeGreaterThanOrEqual(44);
    }
    await expect(google.locator('svg path')).toHaveCount(4);
    const status = page.locator('.soon[role="status"]');
    await expect(status).toHaveText('');

    await google.click();
    await expect(status).toHaveText('Em breve.');
    await signUp.click();
    await expect(status).toHaveText('Em breve.');
    expect(requests.filter((url) => /google|gstatic|accounts\./i.test(url))).toEqual([]);
    await expect(page.locator('script[src*="google"]')).toHaveCount(0);
  });

  test('"Esqueci Minha Senha" é um link discreto, menor que "Entrar", com 44 px de toque', async ({
    page,
  }) => {
    await openLogin(page);
    const forgot = page.getByRole('link', { name: 'Esqueci Minha Senha' });
    await expect(forgot).toHaveAttribute('href', '/recuperar-senha');
    const enter = (await submit(page).boundingBox())!;
    const box = (await forgot.boundingBox())!;
    expect(box.height).toBeGreaterThanOrEqual(44);
    expect(box.width).toBeGreaterThanOrEqual(44);
    expect(box.width).toBeLessThan(enter.width * 0.8);
    expect(box.y).toBeGreaterThan(enter.y + enter.height - 1);
    const size = (locator: Locator) =>
      locator.evaluate((node) => parseFloat(getComputedStyle(node).fontSize));
    expect(await size(forgot)).toBeLessThan(await size(submit(page)));

    await page.keyboard.press('Shift');
    await forgot.focus();
    await expect(forgot).toBeFocused();
    const outline = await forgot.evaluate((node) => getComputedStyle(node).outlineStyle);
    expect(outline).not.toBe('none');
  });
});

/** Palavras partidas entre duas linhas e trechos que saem do cartão (texto cortado). */
async function textProblems(page: Page): Promise<string[]> {
  return page.locator('app-auth-layout .card').evaluate((card) => {
    const bounds = card.getBoundingClientRect();
    const problems: string[] = [];
    const walker = document.createTreeWalker(card, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      for (const match of (node.textContent ?? '').matchAll(/\S+/g)) {
        const range = document.createRange();
        range.setStart(node, match.index);
        range.setEnd(node, match.index + match[0].length);
        const rects = [...range.getClientRects()].filter((rect) => rect.width > 0);
        if (new Set(rects.map((rect) => Math.round(rect.top))).size > 1) {
          problems.push(`partida: ${match[0]}`);
        }
        if (rects.some((rect) => rect.left < bounds.left - 1 || rect.right > bounds.right + 1)) {
          problems.push(`fora do cartão: ${match[0]}`);
        }
      }
    }
    return problems;
  });
}

/** Rótulos e valores curtos da confirmação que ocupam mais de uma linha. */
async function wrappedFacts(page: Page): Promise<string[]> {
  return page.locator('.facts').evaluate((list) =>
    [...list.querySelectorAll('.device-label, .network-label, .network-value')]
      .filter((element) => {
        const range = document.createRange();
        range.selectNodeContents(element);
        const tops = [...range.getClientRects()]
          .filter((rect) => rect.width > 0)
          .map((rect) => Math.round(rect.top));
        return new Set(tops).size > 1;
      })
      .map((element) => element.textContent?.trim() ?? ''),
  );
}

for (const width of [320, 360, 390, 430]) {
  test(`confirmação do QR sem rótulo quebrado nem texto cortado em ${width} px, também com letra grande`, async ({
    page,
    context,
  }) => {
    const qr = newQrServer();
    qr.requests.push({
      code: 'Qr1aaaaaaaaaaaaa',
      secret: 'segredo-do-pc',
      userAgent: 'Windows',
      status: 'pending',
    });
    qr.verification = 'password';
    qr.sameNetwork = false;
    const identity = await mockIdentityApi(context, { qr });
    identity.loggedIn = true;
    await page.setViewportSize({ width, height: 844 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto(`/entrar/qr?codigo=${qr.requests[0].code}`);
    await expect(page.locator('#qr-password')).toBeVisible();

    for (const large of [false, true]) {
      if (large) await page.evaluate(() => (document.documentElement.style.fontSize = '32px'));
      await page.waitForTimeout(100);
      expect(await textProblems(page), large ? 'letra grande' : 'letra normal').toEqual([]);
      expect(await wrappedFacts(page), large ? 'letra grande' : 'letra normal').toEqual([]);
      await expectNoHorizontalScroll(page);
    }
  });
}
