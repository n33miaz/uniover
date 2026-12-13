import { Page } from '@playwright/test';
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

test('os ícones das pontas das pílulas ficam à mesma distância da borda em cima e embaixo', async ({
  page,
}) => {
  await openTv(page);
  const gaps = await page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('app-tv-bottom-keys .pill')].map((pill) => {
      const box = pill.getBoundingClientRect();
      const icons = [...pill.querySelectorAll('.pill-btn svg')].map((svg) =>
        svg.getBoundingClientRect(),
      );
      return {
        top: icons[0].top - box.top,
        bottom: box.bottom - icons[icons.length - 1].bottom,
      };
    }),
  );
  expect(gaps).toHaveLength(2);
  for (const { top, bottom } of gaps) expect(Math.abs(top - bottom)).toBeLessThan(0.5);
});

test('o + do volume tem a mesma animação do − e o voltar mexe só o ícone', async ({ page }) => {
  await openTv(page);
  expect(await iconAnimation(page, 'Aumentar o volume')).toBe('fx-minus');
  expect(await iconAnimation(page, 'Diminuir o volume')).toBe('fx-minus');
  expect(await iconAnimation(page, 'Voltar')).toBe('tv-wiggle');
  // O fundo da tecla não anda: só o ícone se mexe.
  expect(await key(page, 'Voltar').evaluate((el) => getComputedStyle(el).animationName)).toBe(
    'none',
  );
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

test('o Teclado fica com o fundo destacado enquanto o painel dele está aberto', async ({ page }) => {
  await openTv(page);
  const keyboard = page.locator('app-tv-bottom-keys .aux.keyboard');
  await keyboard.click();
  await expect(page.getByRole('dialog', { name: 'Teclado' })).toBeVisible();
  await expect(keyboard).toHaveClass(/\bopen\b/);
  await expect(keyboard).toHaveAttribute('aria-expanded', 'true');
  const lit = () => keyboard.evaluate((el) => getComputedStyle(el, '::after').opacity);
  await expect.poll(lit).toBe('1');

  await page.getByRole('dialog', { name: 'Teclado' }).getByRole('button', { name: 'Fechar' }).click();
  await expect(page.getByRole('dialog', { name: 'Teclado' })).toHaveCount(0);
  await expect(keyboard).not.toHaveClass(/\bopen\b/);
  await expect(keyboard).toHaveAttribute('aria-expanded', 'false');
});
