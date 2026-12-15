import { Locator, Page } from '@playwright/test';
import { expect, expectNoHorizontalScroll, screenshot, test } from '../fixtures';
import { expectNoA11yViolations, smallTargets } from '../screens/screen-helpers';

// O service worker esconderia os pedidos à API do teste.
test.use({ serviceWorkers: 'block' });

/** Pasta das imagens de conferência; sem a variável, o teste só confere as medidas. */
const SHOTS = process.env['LANDING_SHOTS'];

async function open(page: Page): Promise<void> {
  await page.goto('/conhecer');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(page.locator('#boot-skeleton')).toHaveCount(0);
}

const tv = (page: Page) => page.locator('app-landing-tv-scene');
const pc = (page: Page) => page.locator('app-landing-pc-scene');
const training = (page: Page) => page.locator('app-landing-training-scene');

/** As animações em andamento só podem mexer em `transform` e `opacity`. */
async function animatedProperties(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const meta = ['offset', 'computedOffset', 'easing', 'composite'];
    const names = document
      .querySelector('app-landing-page')!
      .getAnimations({ subtree: true })
      .flatMap((animation) => (animation.effect as KeyframeEffect).getKeyframes())
      .flatMap((frame) => Object.keys(frame))
      .filter((name) => !meta.includes(name));
    return [...new Set(names)].sort();
  });
}

test('abre sem conta, não chama a API e leva a entrar e a instalar', async ({ page }) => {
  const api: string[] = [];
  page.on('request', (request) => {
    const { pathname } = new URL(request.url());
    if (pathname.startsWith('/api/')) api.push(`${request.method()} ${pathname}`);
  });
  await open(page);
  await expect(page).toHaveURL(/\/conhecer$/);
  for (const scene of [tv(page), pc(page), training(page)]) await scene.scrollIntoViewIfNeeded();
  await page.waitForTimeout(1500);
  expect(api).toEqual([]);

  const main = page.getByRole('main');
  await expect(main.getByRole('link', { name: 'Instalar no PC' }).first()).toHaveAttribute(
    'href',
    '/conectar',
  );
  await main.getByRole('link', { name: 'Entrar', exact: true }).first().click();
  await expect(page).toHaveURL(/\/entrar$/);
});

test.describe('cenas pelo teclado', () => {
  // Sem a demonstração automática, o ponto de partida de cada cena é sempre o mesmo.
  test.use({ contextOptions: { reducedMotion: 'reduce' } });

  test('TV: as setas movem o foco, OK abre e Voltar fecha', async ({ page }) => {
    await open(page);
    const status = tv(page).getByRole('status');
    await expect(status).toHaveText('Em foco: Filmes');
    await tv(page).getByRole('button', { name: 'OK' }).focus();
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowDown');
    await expect(status).toHaveText('Em foco: Infantil');
    await page.keyboard.press('ArrowDown');
    await expect(status).toHaveText('Em foco: Infantil');
    await page.keyboard.press('Enter');
    await expect(status).toHaveText('Aberto: Infantil');
    await page.keyboard.press('Escape');
    await expect(status).toHaveText('Em foco: Infantil');
  });

  test('PC: as setas levam o ponteiro e Enter clica', async ({ page }) => {
    await open(page);
    const status = pc(page).getByRole('status');
    const pad = pc(page).getByRole('button', { name: /Área de toque/ });
    await pad.focus();
    const pointer = pc(page).locator('.pointer');
    const before = (await pointer.boundingBox())!;
    for (let i = 0; i < 12; i++) await page.keyboard.press('ArrowLeft');
    expect((await pointer.boundingBox())!.x).toBeLessThan(before.x - 40);
    for (let i = 0; i < 6; i++) await page.keyboard.press('ArrowUp');
    await page.keyboard.press('Enter');
    await expect(status).toHaveText(/^Fotos aberta/);
  });

  test('Treino: registra a série e o descanso conta sozinho', async ({ page }) => {
    await open(page);
    const scene = training(page);
    await scene.getByRole('button', { name: 'Aumentar a carga' }).focus();
    await page.keyboard.press('Enter');
    await expect(scene.getByText('62,5', { exact: true })).toBeVisible();
    await scene.getByRole('button', { name: 'Concluir Série' }).focus();
    await page.keyboard.press('Enter');
    await expect(scene.getByRole('listitem').first()).toContainText('62,5 kg x 10');
    const skip = scene.getByRole('button', { name: 'Pular Descanso' });
    await expect(skip).toBeFocused();
    await expect(scene.getByRole('timer')).toHaveText('0:30');
    await expect(scene.getByRole('timer')).toHaveText(/0:2[5-8]/);
    await page.keyboard.press('Enter');
    await expect(scene.getByRole('button', { name: 'Concluir Série' })).toBeFocused();
    await expect(scene.getByText('Série 2 de 4')).toBeVisible();
  });
});

test('PC: deslizar na área de toque leva o ponteiro e o toque clica', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await open(page);
  const pad = pc(page).getByRole('button', { name: /Área de toque/ });
  await pad.scrollIntoViewIfNeeded();
  const box = (await pad.boundingBox())!;
  const pointer = pc(page).locator('.pointer');
  const before = (await pointer.boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.8, box.y + box.height * 0.7);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.4, { steps: 8 });
  await page.mouse.up();
  const after = (await pointer.boundingBox())!;
  expect(after.x).toBeLessThan(before.x - 30);
  expect(after.y).toBeLessThan(before.y - 10);
});

test('o toque no meio de cada controle das cenas chega ao próprio controle', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await open(page);
  const missed = await page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('app-landing-phone button:enabled')]
      .filter((button) => {
        button.scrollIntoView({ block: 'center' });
        const box = button.getBoundingClientRect();
        const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
        return !button.contains(hit);
      })
      .map((button) => button.getAttribute('aria-label') ?? button.textContent!.trim()),
  );
  expect(missed).toEqual([]);
});

test('com movimento, cada cena se apresenta e só transform e opacity animam', async ({ page }) => {
  await open(page);
  expect(['opacity', 'transform']).toEqual(expect.arrayContaining(await animatedProperties(page)));
  await tv(page).getByRole('button', { name: 'OK' }).scrollIntoViewIfNeeded();
  await expect(tv(page).getByRole('status')).not.toHaveText('Em foco: Filmes');
  // Ponteiro de verdade no centro da tecla: o `click()` calcula outro ponto para um botão dentro de camadas 3D.
  await page.waitForTimeout(4000);
  const key = (await tv(page).getByRole('button', { name: 'OK' }).boundingBox())!;
  await page.mouse.click(key.x + key.width / 2, key.y + key.height / 2);
  await expect(tv(page).getByRole('status')).toHaveText(/^Aberto: /);
  expect(['opacity', 'transform']).toEqual(expect.arrayContaining(await animatedProperties(page)));
});

test('movimento reduzido: tudo à vista, nada se mexe sozinho', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await open(page);
  await tv(page).scrollIntoViewIfNeeded();
  await page.waitForTimeout(1500);
  await expect(tv(page).getByRole('status')).toHaveText('Em foco: Filmes');
  const running = await page.evaluate(
    () => document.getAnimations().filter((animation) => animation.playState === 'running').length,
  );
  expect(running).toBe(0);
  for (const name of ['TV', 'PC', 'Treino', 'Como Começar', 'Segurança Que Dá para Conferir']) {
    await expect(page.getByRole('heading', { level: 2, name, exact: true })).toBeVisible();
  }
});

for (const width of [360, 390, 820, 1366]) {
  test(`os links das provas seguem um padrão só em ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await open(page);
    const links = await page.locator('.proofs a, .links a').evaluateAll((nodes) =>
      nodes.map((node) => {
        const style = getComputedStyle(node);
        const text = document.createRange();
        text.selectNodeContents(node);
        return {
          name: node.textContent!.trim(),
          pattern: [style.fontSize, style.fontWeight, style.textDecorationLine].join(' '),
          rounded: parseFloat(style.borderTopLeftRadius) > 0,
          lines: new Set([...text.getClientRects()].map((box) => Math.round(box.top))).size,
          height: node.getBoundingClientRect().height,
        };
      }),
    );
    expect(links).toHaveLength(6);
    for (const link of links) {
      expect(link.pattern, link.name).toBe('14px 700 underline');
      expect(link.rounded, link.name).toBe(true);
      expect(link.lines, link.name).toBe(1);
      expect(link.height, link.name).toBeGreaterThanOrEqual(43.5);
    }
  });
}

test('o anel de foco dos botões finais é claro sobre o painel escuro', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  await open(page);
  // Uma tecla antes: o foco dado por código só conta como foco de teclado depois dela.
  await page.keyboard.press('Shift');
  for (const button of await page.locator('.final .ui-btn').all()) {
    await button.focus();
    await expect(button).toHaveCSS('outline-style', 'solid');
    await expect(button).toHaveCSS('outline-color', 'rgb(152, 196, 163)');
  }
});

/** Texto e controles que passam da borda: o `overflow-x: clip` da página esconderia a sobra do `scrollWidth`. */
async function outside(root: Locator): Promise<string[]> {
  return root.evaluate((node) =>
    [...node.querySelectorAll('a, button, h1, h2, h3, p, li, [role=status]')]
      .filter((element) => {
        const box = element.getBoundingClientRect();
        return box.width > 1 && (box.left < -1 || box.right > innerWidth + 1);
      })
      .map((element) => `${element.tagName} ${element.textContent!.trim().slice(0, 30)}`),
  );
}

for (const width of [360, 390, 820, 1366]) {
  for (const colorScheme of ['light', 'dark'] as const) {
    test(`cabe em ${width} px no tema ${colorScheme}`, async ({ page }) => {
      await page.setViewportSize({ width, height: width < 800 ? 800 : 820 });
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
      await open(page);
      await expectNoHorizontalScroll(page);
      expect(await outside(page.locator('app-landing-page'))).toEqual([]);
      expect(await smallTargets(page)).toEqual([]);
      await expectNoA11yViolations(page);
      if (SHOTS) {
        await screenshot(page, `${SHOTS}/${width}-${colorScheme}.png`, { fullPage: true });
      }
    });
  }
}
