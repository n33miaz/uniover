import { Locator, Page } from '@playwright/test';
import { mockIdentityApi, OWNER } from '../auth/identity-mock';
import { expect, test } from '../fixtures';
import { TvMock, emitSse, installFakeEventSource, mockTvApi, sseUrls } from './tv-mock';

// Teclas de baixo do controle da TV: o toque em cada uma e o desenho das pílulas.
test.use({ serviceWorkers: 'block' });

let tv: TvMock;

test.beforeEach(async ({ context, page }) => {
  const identity = await mockIdentityApi(context);
  tv = await mockTvApi(context, identity);
  await installFakeEventSource(page);
});

async function openTv(page: Page) {
  await page.goto('/entrar');
  await page.getByLabel('E-mail').fill(OWNER.email);
  await page.getByLabel('Senha', { exact: true }).fill(OWNER.password);
  await page.getByRole('button', { name: 'Entrar', exact: true }).click();
  await expect(page).toHaveURL(/\/$/);
  await page.goto('/tv');
  await expect.poll(() => sseUrls(page)).toEqual(['/api/v1/tv/events']);
  await emitSse(page, 'tv.state', tv.state);
  await emitSse(page, 'tv.shortcuts', tv.shortcuts);
}

const key = (page: Page, label: string) =>
  page.locator(`app-tv-bottom-keys button[aria-label="${label}"]`);

/**
 * A animação que o ícone da tecla toca ao toque (a tecla e o ícone com a classe `fx`, como a diretiva faz), sem o
 * prefixo que o Angular põe nas animações do componente. Lida assim, e não durante o toque, não depende de pegar a
 * animação curta no meio.
 */
async function iconAnimation(page: Page, label: string): Promise<string> {
  return key(page, label).evaluate((button) => {
    const icon = button.querySelector('app-tv-icon')!;
    button.classList.add('fx');
    icon.classList.add('fx');
    const name = getComputedStyle(icon).animationName.replace(/^.*_/, '');
    button.classList.remove('fx');
    icon.classList.remove('fx');
    return name;
  });
}

test('as pílulas têm os ícones à mesma distância das pontas, os rótulos na mesma altura e a altura dos redondos', async ({
  page,
}) => {
  // O número novo entra deslizando 6 px (`level-in`): medido no meio da entrada, ele sairia do centro.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await openTv(page);
  await emitSse(page, 'tv.state', { ...tv.state, volume: 23 });
  await expect(page.locator('app-tv-bottom-keys .level strong')).toHaveText('23');
  await expect(page.getByText('VOL', { exact: true })).toHaveCount(0);
  await expect(page.getByText('CH', { exact: true })).toHaveCount(1);
  const pills = await page.evaluate(() => {
    const grid = document.querySelector('app-tv-bottom-keys .round-grid')!.getBoundingClientRect();
    return [...document.querySelectorAll<HTMLElement>('app-tv-bottom-keys .pill')].map((pill) => {
      const box = pill.getBoundingClientRect();
      // O desenho (sem o traço), não o quadro de 24 do ícone.
      const [top, bottom] = [...pill.querySelectorAll('.pill-btn svg path')].map((path) =>
        path.getBoundingClientRect(),
      );
      const label = pill.querySelector('.level > *')!.getBoundingClientRect();
      return {
        top: top.top + top.height / 2 - box.top,
        bottom: box.bottom - (bottom.top + bottom.height / 2),
        widths: [top.width, bottom.width],
        label: label.top + label.height / 2,
        middle: box.top + box.height / 2,
        heightDiff: Math.abs(box.height - grid.height),
        buttons: [...pill.querySelectorAll('.pill-btn')].map(
          (b) => b.getBoundingClientRect().height,
        ),
      };
    });
  });
  expect(pills).toHaveLength(2);
  expect(Math.abs(pills[0].label - pills[1].label)).toBeLessThanOrEqual(0.5);
  for (const { top, bottom, widths, label, middle, heightDiff, buttons } of pills) {
    expect(Math.abs(top - 28)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(bottom - 28)).toBeLessThanOrEqual(0.5);
    for (const width of widths) expect(Math.abs(width - 20)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(label - middle)).toBeLessThanOrEqual(0.5);
    expect(heightDiff).toBeLessThan(0.5);
    for (const height of buttons) expect(height).toBeGreaterThanOrEqual(44);
  }
});

test('o mudo ativo mostra o alto-falante com o x', async ({ page }) => {
  await openTv(page);
  const mute = key(page, 'Mudo');
  const cross = mute.locator('.state.on path:not(.inner)');
  await expect(mute).toHaveAttribute('aria-pressed', 'false');
  await expect(cross).toHaveCSS('opacity', '1');
  await expect(mute.locator('.state.on')).toHaveCSS('opacity', '0');
  await mute.click();
  await expect(mute).toHaveAttribute('aria-pressed', 'true');
  await expect(mute.locator('.state.on')).toHaveCSS('opacity', '1');
  await expect(mute.locator('.state.off')).toHaveCSS('opacity', '0');
  await expect(cross).toHaveAttribute('d', /M16 9\.5l4\.5 5 M20\.5 9\.5l-4\.5 5$/);
});

test('nenhuma tecla de baixo mostra o realce azul do navegador ao tocar, segurar ou focar', async ({
  page,
}) => {
  // Um toque curto e um longo (600 ms) em cada uma das teclas: passa do prazo padrão numa máquina carregada.
  test.setTimeout(90_000);
  await openTv(page);
  const keys = page.locator('app-tv-bottom-keys button:not(:disabled, .keyboard)');
  const count = await keys.count();
  expect(count).toBeGreaterThan(8);
  const look = (index: number) =>
    keys.nth(index).evaluate((el) => {
      const style = getComputedStyle(el);
      // O WebKit fora do iPhone não tem o realce de toque (nem a propriedade): ali não há o que conferir.
      const tapSupported = CSS.supports('-webkit-tap-highlight-color', 'transparent');
      return {
        tap: tapSupported ? style.getPropertyValue('-webkit-tap-highlight-color') : 'transparent',
        outline: style.outlineStyle,
        ring: style.boxShadow,
        visible: el.matches(':focus-visible'),
      };
    });
  for (let index = 0; index < count; index++) {
    const box = (await keys.nth(index).boundingBox())!;
    // Toque curto e toque longo: sem realce do navegador, sem anel.
    await keys.nth(index).click();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.waitForTimeout(600);
    await page.mouse.up();
    const pressed = await look(index);
    expect(pressed.tap).toMatch(/^(rgba\(0, 0, 0, 0\)|transparent)$/);
    expect(pressed.outline).toBe('none');
    expect(pressed.visible).toBe(false);
  }
  // Foco pelo teclado: o anel é o do acento do app (sombra), nunca o contorno padrão.
  await page.keyboard.press('Shift');
  await keys.first().evaluate((el) => (el as HTMLElement).focus());
  const focused = await look(0);
  expect(focused.outline).toBe('none');
  expect(focused.ring).not.toBe('none');
});

const PILL_HALVES = [
  { label: 'Aumentar o volume', half: 'more' },
  { label: 'Diminuir o volume', half: 'less' },
  { label: 'Próximo canal', half: 'more' },
  { label: 'Canal anterior', half: 'less' },
] as const;

/** A luz da metade (`.hl`) da pílula da tecla e a sombra interna da própria tecla. */
const halfLook = (page: Page, label: string, half: 'more' | 'less') =>
  key(page, label).evaluate((button, which) => {
    const light = button.closest('.pill')!.querySelector<HTMLElement>(`.hl.${which}`)!;
    const style = getComputedStyle(light);
    return {
      opacity: style.opacity,
      transform: style.transform,
      shadow: getComputedStyle(button).boxShadow,
      pillBorder: getComputedStyle(button.closest('.pill')!).borderTopColor,
    };
  }, half);

test('o foco do teclado acende a metade da pílula como o passar do mouse, sem borda', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await openTv(page);
  await page.mouse.move(0, 0);
  const rest = await halfLook(page, 'Aumentar o volume', 'more');
  expect(rest.opacity).toBe('0');
  for (const { label, half } of PILL_HALVES) {
    // Tab até a metade, como quem usa o teclado.
    for (let step = 0; step < 40; step++) {
      await page.keyboard.press('Tab');
      if (await key(page, label).evaluate((el) => el === document.activeElement)) break;
    }
    expect(await key(page, label).evaluate((el) => el.matches(':focus-visible'))).toBe(true);
    const lit = await halfLook(page, label, half);
    expect(lit.opacity).toBe('1');
    expect(lit.transform).toBe('none');
    expect(lit.shadow).toBe('none');
    // A linha da pílula não muda de cor só pelo foco.
    expect(lit.pillBorder).toBe(rest.pillBorder);
  }
});

/** Contraste WCAG entre o contorno da tecla em foco e o fundo da pílula. */
const ringContrast = (page: Page, label: string) =>
  key(page, label).evaluate((button) => {
    const luminance = (colour: string) => {
      const [r, g, b] = colour.match(/[\d.]+/g)!.map((raw) => {
        const v = Number(raw) / 255;
        return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const style = getComputedStyle(button);
    // Um contorno transparente não se vê: vale contraste nenhum.
    if (/, 0\)$/.test(style.outlineColor)) return { style: style.outlineStyle, ratio: 1 };
    const ring = luminance(style.outlineColor);
    const back = luminance(getComputedStyle(button.closest('.pill')!).backgroundColor);
    return {
      style: style.outlineStyle,
      ratio: (Math.max(ring, back) + 0.05) / (Math.min(ring, back) + 0.05),
    };
  });

for (const [theme, colorScheme] of [
  ['claro', 'light'],
  ['escuro', 'dark'],
] as const) {
  test(`no tema ${theme} o foco do teclado nas metades da pílula tem contraste de pelo menos 3:1`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: 'reduce', colorScheme });
    await openTv(page);
    for (const { label } of PILL_HALVES) {
      for (let step = 0; step < 40; step++) {
        await page.keyboard.press('Tab');
        if (await key(page, label).evaluate((el) => el === document.activeElement)) break;
      }
      const ring = await ringContrast(page, label);
      expect(ring.style).toBe('solid');
      expect(ring.ratio, label).toBeGreaterThanOrEqual(3);
    }
  });
}

test('o clique do mouse não acende a metade da pílula pelo foco', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await openTv(page);
  await key(page, 'Aumentar o volume').click();
  await page.mouse.move(0, 0);
  expect(await key(page, 'Aumentar o volume').evaluate((el) => el.matches(':focus-visible'))).toBe(
    false,
  );
  const after = await halfLook(page, 'Aumentar o volume', 'more');
  expect(after.opacity).toBe('0');
  expect(after.shadow).toBe('none');
});

test.describe('com mouse', () => {
  // Os tempos do passar do mouse só existem em `@media (hover: hover)`, que os aparelhos de toque não casam.
  test.use({ hasTouch: false, isMobile: false });

  test('a luz das pílulas acende e apaga no mesmo tempo da luz das setas', async ({ page }) => {
    await openTv(page);
    const times = (locator: Locator, pseudo?: string, on = false) =>
      locator.evaluate(
        (el, { pseudo, on }) => {
          if (on) el.classList.add('lit');
          const { transitionProperty, transitionDuration, transitionDelay } = getComputedStyle(
            el,
            pseudo,
          );
          if (on) el.classList.remove('lit');
          return { transitionProperty, transitionDuration, transitionDelay };
        },
        { pseudo, on },
      );
    const arrow = page.locator('app-directional-ring .seg.up');
    const off = await times(arrow, '::before');
    const on = await times(arrow, '::before', true);
    expect(on.transitionDuration).toBe('0.06s, 0.12s');
    expect(off.transitionDuration).toBe('0.18s, 0s');
    for (const { label, half } of PILL_HALVES) {
      const button = key(page, label);
      const light = page.locator(`.pill:has(button[aria-label="${label}"]) .hl.${half}`);
      await page.mouse.move(0, 0);
      // Toque: a cor da tecla.
      expect(await times(button, '::after')).toEqual(off);
      expect(await times(button, '::after', true)).toEqual(on);
      // Passar do mouse: a luz da metade.
      await expect.poll(() => times(light)).toEqual(off);
      await button.hover();
      await expect.poll(() => times(light)).toEqual(on);
      // Foco do teclado: a mesma luz.
      await page.mouse.move(0, 0);
      await page.keyboard.press('Shift');
      await button.focus();
      await expect.poll(() => times(light)).toEqual(on);
      await button.blur();
    }
    // Só as pílulas mudam: os redondos seguem com a luz demorada.
    expect((await times(key(page, 'Voltar'), '::after')).transitionDuration).toBe('0.9s, 0s');
    expect((await times(key(page, 'Voltar'), '::after', true)).transitionDuration).toBe(
      '0.14s, 0.28s',
    );
  });
});

test('o + do volume tem a mesma animação do − e o voltar mexe só o ícone', async ({ page }) => {
  await openTv(page);
  expect(await iconAnimation(page, 'Aumentar o volume')).toBe('fx-minus');
  expect(await iconAnimation(page, 'Diminuir o volume')).toBe('fx-minus');
  expect(await iconAnimation(page, 'Voltar')).toBe('tv-wiggle');
  // O fundo da tecla não anda: só o ícone se mexe (lido com a tecla na classe fx, como durante o toque).
  expect(
    await key(page, 'Voltar').evaluate((el) => {
      el.classList.add('fx');
      const name = getComputedStyle(el).animationName;
      el.classList.remove('fx');
      return name;
    }),
  ).toBe('none');
});

test('início, engrenagem e mudo pintam o miolo do ícone por alguns instantes', async ({ page }) => {
  await page.clock.install();
  await openTv(page);
  const inner = key(page, 'Início da TV').locator('svg path.inner');
  await expect(inner).toHaveCSS('opacity', '0');
  await key(page, 'Início da TV').click();
  // Aceso: o miolo aparece cheio. Quanto tempo ele fica é dos testes da diretiva (relógio falso).
  await expect.poll(() => inner.evaluate((el) => Number(getComputedStyle(el).opacity))).toBe(1);
  await page.clock.runFor(3000);
  await expect.poll(() => inner.evaluate((el) => Number(getComputedStyle(el).opacity))).toBe(0);
});

test('o Teclado fica com o fundo destacado enquanto o painel dele está aberto', async ({
  page,
}) => {
  await page.clock.install();
  await openTv(page);
  const keyboard = page.locator('app-tv-bottom-keys .aux.keyboard');
  await keyboard.click();
  await expect(page.getByRole('dialog', { name: 'Teclado' })).toBeVisible();
  await expect(keyboard).toHaveClass(/\bopen\b/);
  await expect(keyboard).toHaveAttribute('aria-expanded', 'true');
  // Bem depois da luz do toque apagar, o fundo continua destacado porque o painel está aberto.
  await page.clock.runFor(4000);
  await expect(keyboard).not.toHaveClass(/\blit\b/);
  const lit = () => keyboard.evaluate((el) => getComputedStyle(el, '::after').opacity);
  await expect.poll(lit).toBe('1');

  await page
    .getByRole('dialog', { name: 'Teclado' })
    .getByRole('button', { name: 'Fechar' })
    .click();
  await expect(page.getByRole('dialog', { name: 'Teclado' })).toHaveCount(0);
  await expect(keyboard).not.toHaveClass(/\bopen\b/);
  await expect(keyboard).toHaveAttribute('aria-expanded', 'false');
});
