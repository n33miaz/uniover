import { readFileSync } from 'node:fs';
import { Locator, Page } from '@playwright/test';
import { mockIdentityApi } from '../auth/identity-mock';
import { expect, expectNoHorizontalScroll, screenshot, test } from '../fixtures';
import { expectNoA11yViolations, smallTargets } from '../screens/screen-helpers';

// O service worker esconderia os pedidos à API do teste.
test.use({ serviceWorkers: 'block' });

/** Pasta das imagens de conferência; sem a variável, o teste só confere as medidas. */
const SHOTS = process.env['LANDING_SHOTS'];

async function open(page: Page): Promise<void> {
  await page.goto('/conhecer');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  // The app's own loading cover outlives the static one; a capture taken under it measures the cover, not the page.
  await expect(page.locator('#boot-skeleton, app-update-skeleton .bs-root')).toHaveCount(0);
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

test('a raiz sem conta é a apresentação, sem o desenho da Início antes e só com a conferência da sessão', async ({
  context,
  page,
}) => {
  const identity = await mockIdentityApi(context);
  identity.refreshDelayMs = 1500;
  const api: string[] = [];
  page.on('request', (request) => {
    const { pathname } = new URL(request.url());
    if (pathname.startsWith('/api/')) api.push(`${request.method()} ${pathname}`);
  });
  // Cada quadro desde o primeiro: que desenho de abertura esteve à vista.
  await page.addInitScript(() => {
    const seen = new Set<string>();
    (window as unknown as { __drawings: Set<string> }).__drawings = seen;
    const look = () => {
      for (const drawing of document.querySelectorAll<HTMLElement>('.bs-variant, .bs-draw')) {
        const style = getComputedStyle(drawing);
        if (style.display === 'none' || style.visibility === 'hidden') continue;
        seen.add([...drawing.classList].find((name) => /^bs-(home|plain)$/.test(name)) ?? 'other');
      }
      requestAnimationFrame(look);
    };
    look();
  });
  await page.goto('/');
  await expect(page.locator('app-landing-page')).toBeVisible();
  await expect(page.locator('#boot-skeleton, app-update-skeleton .bs-root')).toHaveCount(0);
  await expect(page).toHaveURL(/:\d+\/$/);
  const drawings = await page.evaluate(() => [
    ...(window as unknown as { __drawings: Set<string> }).__drawings,
  ]);
  expect(drawings).toEqual(['bs-plain']);
  expect(api).toEqual(['POST /api/v1/identity/auth/refresh']);

  // O atalho de um módulo rola até a cena e fica no mesmo endereço.
  await page.getByRole('navigation').getByRole('link', { name: 'PC' }).click();
  await expect(page).toHaveURL(/:\d+\/#pc$/);
  await expect(pc(page).getByRole('heading', { level: 2 })).toBeInViewport();
});

test('quem entrou abre a raiz na Início, e outro endereço sem sessão pede o login', async ({
  context,
  page,
}) => {
  const identity = await mockIdentityApi(context);
  await page.goto('/tv');
  await expect(page).toHaveURL(/\/entrar\?next=%2Ftv$/);
  identity.loggedIn = true;
  await page.goto('/');
  await expect(page.locator('app-home-page')).toBeVisible();
  await expect(page.locator('app-landing-page')).toHaveCount(0);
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

test('the links at the top take their own taps before any scene has been in view', async ({
  page,
}) => {
  // With motion on, the scenes below wait tilted in 3D: far away, their projection may reach the top of the page.
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await open(page);
  const links = page.locator('.hero:not(.final) a');
  await expect(links).toHaveCount(5);
  const taken = await links.evaluateAll((nodes) =>
    nodes.flatMap((node) => {
      node.scrollIntoView({ block: 'nearest' });
      const box = node.getBoundingClientRect();
      const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
      return hit?.closest('.hero')
        ? []
        : [`${node.textContent!.trim()}: ${hit?.getAttribute('class') ?? 'nothing'}`];
    }),
  );
  expect(taken).toEqual([]);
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

/** Quantos estados diferentes a cena mostrou no tempo dado. */
async function states(scene: Locator, ms: number): Promise<number> {
  return scene.evaluate(async (node, wait) => {
    const seen = new Set<string>();
    const pointer = node.querySelector<HTMLElement>('.pointer');
    const until = performance.now() + wait;
    while (performance.now() < until) {
      seen.add(`${node.querySelector('[role=status]')!.textContent}${pointer?.style.cssText}`);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return seen.size;
  }, ms);
}

for (const size of [
  { width: 390, height: 844 },
  { width: 844, height: 330 },
  { width: 1280, height: 800 },
]) {
  test(`com movimento, as três cenas seguem mudando enquanto à vista em ${size.width}x${size.height}`, async ({
    page,
  }) => {
    // Só as esperas das três cenas somam 27 s.
    test.setTimeout(60_000);
    await page.setViewportSize(size);
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await open(page);
    for (const scene of [tv(page), pc(page), training(page)]) {
      await scene.locator('.stage').evaluate((node) => node.scrollIntoView({ block: 'center' }));
      await expect(scene).toHaveClass(/in-view/);
      // Uma volta inteira da apresentação já passou: antes ela parava aqui para sempre.
      await page.waitForTimeout(5000);
      expect(await states(scene, 4000)).toBeGreaterThan(2);
    }
  });
}

type Touch = (
  type: 'touchStart' | 'touchMove' | 'touchEnd',
  x: number,
  y: number,
) => Promise<unknown>;

/** Toques de verdade, pelo protocolo do Chromium: é o navegador que decide se o dedo rola a página ou é da cena. */
async function realTouch(page: Page): Promise<Touch> {
  const cdp = await page.context().newCDPSession(page);
  return (type, x, y) =>
    cdp.send('Input.dispatchTouchEvent', {
      type,
      touchPoints: type === 'touchEnd' ? [] : [{ x, y }],
    });
}

const SWIPE_STARTS = [
  ['TV, no aparelho', 'app-landing-tv-scene .glass'],
  ['TV, no controle', 'app-landing-tv-scene .ok'],
  ['PC, no monitor', 'app-landing-pc-scene .desk'],
  ['PC, na área de toque', 'app-landing-pc-scene .pad'],
  ['Treino, na barra', 'app-landing-training-scene .barbell'],
  ['Treino, no celular', 'app-landing-training-scene .flip-card'],
  ['Treino, no botão', 'app-landing-training-scene .primary'],
] as const;

for (const [name, target] of SWIPE_STARTS) {
  test(`deslizar na vertical rola a página a partir da cena: ${name}`, async ({
    page,
    browserName,
  }) => {
    test.skip(browserName !== 'chromium', 'o toque de verdade sai pelo protocolo do Chromium');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await open(page);
    const touch = await realTouch(page);
    const start = page.locator(target);
    await start.evaluate((node) => node.scrollIntoView({ block: 'center' }));
    const box = (await start.boundingBox())!;
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    const before = await page.evaluate(() => scrollY);
    await touch('touchStart', x, y);
    for (let step = 1; step <= 10; step++) await touch('touchMove', x, y - step * 20);
    await touch('touchEnd', 0, 0);
    await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(before + 120);
  });
}

test('nenhuma parte das cenas prende a rolagem vertical', async ({ page }) => {
  await open(page);
  const stuck = await page
    .locator('app-landing-page')
    .evaluate((root) =>
      [...root.querySelectorAll('*')]
        .filter((node) => !/auto|manipulation|pan-y/.test(getComputedStyle(node).touchAction))
        .map((node) => `${node.tagName}.${node.getAttribute('class')}`),
    );
  expect(stuck).toEqual([]);
});

test('PC: o dedo que começa de lado leva o ponteiro em qualquer direção sem rolar a página', async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'o toque de verdade sai pelo protocolo do Chromium');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await open(page);
  const touch = await realTouch(page);
  const pad = pc(page).locator('.pad');
  await pad.evaluate((node) => node.scrollIntoView({ block: 'center' }));
  const box = (await pad.boundingBox())!;
  const pointer = pc(page).locator('.pointer');
  const scroll = await page.evaluate(() => scrollY);
  const from = (await pointer.boundingBox())!;
  const x = box.x + box.width * 0.85;
  const y = box.y + box.height * 0.7;
  await touch('touchStart', x, y);
  for (let step = 1; step <= 8; step++) await touch('touchMove', x - step * 10, y);
  for (let step = 1; step <= 8; step++) await touch('touchMove', x - 80, y - step * 10);
  await touch('touchEnd', 0, 0);
  await expect.poll(async () => (await pointer.boundingBox())!.x).toBeLessThan(from.x - 30);
  await expect.poll(async () => (await pointer.boundingBox())!.y).toBeLessThan(from.y - 30);
  expect(await page.evaluate(() => scrollY)).toBe(scroll);
});

test('o dedo que rola a página não encerra a apresentação; o toque encerra', async ({
  page,
  browserName,
}) => {
  test.skip(
    browserName !== 'chromium',
    'o gesto de rolagem de verdade sai pelo protocolo do Chromium',
  );
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await open(page);
  const touch = await realTouch(page);
  const scrolled = () => page.evaluate(() => scrollY);
  // The finger rests before lifting, so there is no fling: the page moves by what the finger travelled.
  const drag = async (from: number, to: number) => {
    await touch('touchStart', 16, from);
    for (let step = 1; step <= 10; step++) {
      await touch('touchMove', 16, from + ((to - from) * step) / 10);
    }
    await page.waitForTimeout(100);
    await touch('touchEnd', 0, 0);
    // Settled: the same scroll position in four samples in a row, 50 ms apart.
    await page.evaluate(async () => {
      let last = scrollY;
      for (let still = 0; still < 4; ) {
        await new Promise((resolve) => setTimeout(resolve, 50));
        still = scrollY === last ? still + 1 : 0;
        last = scrollY;
      }
    });
  };
  // Inside: the scene covers the window from near its top to past its bottom. `missing` is how far the page still has to
  // scroll to reach the middle of that range, which is only as tall as what the scene has over the window.
  const place = () =>
    tv(page).evaluate((node) => {
      const box = node.getBoundingClientRect();
      return {
        inside: box.top < 60 && box.bottom > innerHeight,
        missing: box.top - (innerHeight - box.height + 60) / 2,
      };
    });
  for (let swipe = 0; swipe < 10; swipe++) {
    const { inside, missing } = await place();
    if (inside) break;
    const travel = Math.max(-400, Math.min(400, missing));
    const from = travel > 0 ? 700 : 200;
    await drag(from, from - travel);
  }
  expect((await place()).inside).toBe(true);

  // One more scroll that surely starts on the scene, with what the scene itself hears from the finger.
  await tv(page).evaluate((node) => {
    for (const type of ['pointercancel', 'pointerup']) {
      node.addEventListener(type, () => {
        node.dataset[type] = String(Number(node.dataset[type] ?? 0) + 1);
      });
    }
  });
  const before = await scrolled();
  await drag(400, 320);
  expect(await scrolled()).toBeGreaterThan(before + 40);
  await expect(tv(page)).toHaveAttribute('data-pointercancel', '1');
  await expect(tv(page)).not.toHaveAttribute('data-pointerup');
  expect((await place()).inside).toBe(true);
  expect(await states(tv(page), 5000)).toBeGreaterThan(2);

  await touch('touchStart', 16, 400);
  await touch('touchEnd', 0, 0);
  await expect(tv(page)).toHaveAttribute('data-pointerup', '1');
  expect(await states(tv(page), 3000)).toBe(1);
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
  for (const name of [
    'TV',
    'PC',
    'Treino',
    'Como Começar',
    'Onde Roda',
    'O Que Protege os Seus Dados',
    'Segurança Que Dá para Conferir',
  ]) {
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
        // The system font differs between machines: a wide one is pinned, then widened, so every machine sees the worst.
        (node as HTMLElement).style.fontFamily = "Verdana, 'DejaVu Sans', sans-serif";
        (node as HTMLElement).style.letterSpacing = '0.08em';
        const style = getComputedStyle(node);
        const text = document.createRange();
        text.selectNodeContents(node);
        const card = node.closest('.ui-card')?.getBoundingClientRect();
        return {
          name: node.textContent!.trim(),
          pattern: [style.fontSize, style.fontWeight, style.textDecorationLine].join(' '),
          rounded: parseFloat(style.borderTopLeftRadius) > 0,
          lines: new Set([...text.getClientRects()].map((box) => Math.round(box.top))).size,
          height: node.getBoundingClientRect().height,
          inCard:
            !card ||
            (text.getBoundingClientRect().left >= card.left &&
              text.getBoundingClientRect().right <= card.right),
        };
      }),
    );
    expect(links).toHaveLength(7);
    for (const link of links) {
      expect(link.pattern, link.name).toBe('14px 700 underline');
      expect(link.rounded, link.name).toBe(true);
      expect(link.lines, link.name).toBe(1);
      expect(link.inCard, link.name).toBe(true);
      expect(link.height, link.name).toBeGreaterThanOrEqual(43.5);
    }
  });
}

test('os blocos da TV e o player do PC mostram as marcas que o projeto já tem', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await open(page);
  await tv(page).scrollIntoViewIfNeeded();
  const logos = page.locator('app-landing-tv-scene .tile img, app-landing-pc-scene .icon img');
  await expect(logos).toHaveCount(6);
  for (const logo of await logos.all()) {
    await logo.evaluate((node) => node.scrollIntoView({ block: 'center' }));
    await expect.poll(() => logo.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(192);
  }
  // Fotos não tem marca no projeto: o bloco fica liso, só com o nome.
  await expect(tv(page).locator('.tile').last().locator('img')).toHaveCount(0);
  await expect(tv(page).locator('.app img')).toHaveAttribute('src', /prime-video/);
});

/**
 * O contraste de cada texto sobre a luz da página: o axe não mede texto sobre degradê. Com os textos transparentes, a
 * captura só tem o fundo; vale o pior ponto dele dentro da caixa do texto.
 */
test.describe('contraste sobre a luz', () => {
  // A página inteira na densidade de um celular passaria de 40 milhões de pontos.
  test.use({ deviceScaleFactor: 1 });
  for (const width of [390, 1366]) {
    for (const colorScheme of ['light', 'dark'] as const) {
      test(`texto sobre a luz tem contraste de 4,5 em ${width} px no tema ${colorScheme}`, async ({
        page,
      }) => {
        await page.setViewportSize({ width, height: 844 });
        await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
        await open(page);
        const texts = page.locator(
          '.hero :is(h1, h2, .intro), .head :is(h2, .lead), .status, .block :is(h2, .note), .steps :is(h3, p), .links a',
        );
        const boxes = await texts.evaluateAll((nodes) =>
          nodes.map((node) => {
            const box = node.getBoundingClientRect();
            const color = getComputedStyle(node).color;
            return {
              name: node.textContent!.trim().slice(0, 30),
              color,
              box: [box.x + scrollX, box.y + scrollY, box.width, box.height],
            };
          }),
        );
        await texts.evaluateAll((nodes) =>
          nodes.forEach((node) => ((node as HTMLElement).style.color = 'transparent')),
        );
        const path = test.info().outputPath('fundo.png');
        await screenshot(page, path, { fullPage: true });
        const shot = readFileSync(path).toString('base64');
        const ratios = await page.evaluate(
          async ({ shot, boxes }) => {
            const bytes = Uint8Array.from(atob(shot), (char) => char.charCodeAt(0));
            const image = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
            // A captura vem na densidade da tela do aparelho; a conta é em pixels de CSS.
            const density = image.width / innerWidth;
            const paint = document
              .createElement('canvas')
              .getContext('2d', { willReadFrequently: true })!;
            const linear = Array.from({ length: 256 }, (_, i) => {
              const value = i / 255;
              return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
            });
            const luminance = (rgb: ArrayLike<number>, at = 0) =>
              0.2126 * linear[rgb[at]] +
              0.7152 * linear[rgb[at + 1]] +
              0.0722 * linear[rgb[at + 2]];
            return boxes.map(({ name, color, box }) => {
              const [x, y, width, height] = box.map((side) => Math.round(side * density));
              paint.canvas.width = width;
              paint.canvas.height = height;
              paint.fillStyle = color;
              paint.fillRect(0, 0, 1, 1);
              const ink = luminance(paint.getImageData(0, 0, 1, 1).data);
              paint.drawImage(image, -x, -y);
              const { data } = paint.getImageData(0, 0, width, height);
              let worst = 21;
              for (let i = 0; i < data.length; i += 4) {
                const back = luminance(data, i);
                worst = Math.min(
                  worst,
                  (Math.max(ink, back) + 0.05) / (Math.min(ink, back) + 0.05),
                );
              }
              return { name, ratio: Math.round(worst * 100) / 100 };
            });
          },
          { shot, boxes },
        );
        test.info().annotations.push({ type: 'contraste', description: JSON.stringify(ratios) });
        expect(ratios.length).toBeGreaterThan(15);
        expect(ratios.filter(({ ratio }) => ratio < 4.5)).toEqual([]);
      });
    }
  }
});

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

test('os links de código das explicações técnicas têm área de toque inteira, também com a lista aberta', async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 800 });
  // Sem movimento: as cenas animadas encolhem os próprios botões no meio da transição 3D.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await open(page);
  await page.locator('app-landing-security-scene details summary').click();
  expect(await smallTargets(page)).toEqual([]);
});

for (const width of [360, 390, 412, 820, 1366]) {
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
