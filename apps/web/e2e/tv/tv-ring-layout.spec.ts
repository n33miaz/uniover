import { Page } from '@playwright/test';
import { IdentityMock, OWNER, mockIdentityApi } from '../auth/identity-mock';
import { expect, test } from '../fixtures';
import { TvMock, emitSse, installFakeEventSource, mockTvApi, sseUrls } from './tv-mock';

// A API é simulada pelas rotas do Playwright, que não enxergam o que passa pelo service worker.
test.use({ serviceWorkers: 'block' });

/** Quanto o espaço de cima e o de baixo do anel podem diferir (px de CSS). */
const TOLERANCE = 1.5;

let identity: IdentityMock;
let tv: TvMock;

test.beforeEach(async ({ context, page }) => {
  identity = await mockIdentityApi(context);
  tv = await mockTvApi(context, identity);
  await installFakeEventSource(page);
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
});

async function openTv(page: Page): Promise<void> {
  await page.goto('/entrar');
  await page.getByLabel('E-mail').fill(OWNER.email);
  await page.getByLabel('Senha', { exact: true }).fill(OWNER.password);
  await page.getByRole('button', { name: 'Entrar', exact: true }).click();
  await expect(page).toHaveURL(/\/$/);
  await page.goto('/tv');
  await expect.poll(() => sseUrls(page)).toEqual(['/api/v1/tv/events']);
  await emitSse(page, 'tv.state', tv.state);
  await emitSse(page, 'tv.shortcuts', tv.shortcuts);
  await expect(page.locator('app-directional-ring .ring')).toBeVisible();
}

interface Gaps {
  readonly above: number;
  readonly below: number;
  readonly ring: number;
}

/**
 * Espaço visível acima e abaixo do anel: de cima, a base da fileira de atalhos; de baixo, o topo dos botões redondos
 * (o mudo e o Teclado ficam nas laterais e não contam). Em paisagem o anel fica sozinho na coluna da esquerda.
 */
async function gaps(page: Page): Promise<Gaps> {
  return page.evaluate(() => {
    const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
    const ring = box('app-directional-ring .ring');
    const below = box('app-tv-bottom-keys .round-grid');
    // A base da fileira de atalhos é o topo do palco menos a folga entre os dois blocos do controle.
    const gap = parseFloat(getComputedStyle(document.querySelector('.remote')!).rowGap);
    return {
      above: ring.top - (box('.stage').top - gap),
      below: below.top - ring.bottom,
      ring: ring.height,
    };
  });
}

test.describe('o anel do controle', () => {
  test('tem o mesmo espaço acima e abaixo, sem contar o mudo e o Teclado', async ({ page }) => {
    await openTv(page);
    // Sem o piso de tamanho (parâmetro `--ring-floor`) o anel centraliza em qualquer tela.
    await page
      .locator('.remote')
      .evaluate((el) => (el as HTMLElement).style.setProperty('--ring-floor', '0px'));
    const { above, below, ring } = await gaps(page);
    test.info().annotations.push({
      type: 'medida',
      description: `acima ${above.toFixed(1)} px, abaixo ${below.toFixed(1)} px, anel ${ring.toFixed(1)} px`,
    });
    expect(
      Math.abs(above - below),
      `acima ${above.toFixed(1)}, abaixo ${below.toFixed(1)}, anel ${ring.toFixed(1)}`,
    ).toBeLessThanOrEqual(TOLERANCE);
  });

  test('com o piso de hoje o anel segue grande e fica mais perto do meio do que antes', async ({
    page,
  }) => {
    await openTv(page);
    const { above, below, ring } = await gaps(page);
    // Antes: 50 px de diferença (6 e 56) no 390x664.
    expect(ring).toBeGreaterThanOrEqual(300);
    expect(
      Math.abs(above - below),
      `acima ${above.toFixed(1)}, abaixo ${below.toFixed(1)}`,
    ).toBeLessThanOrEqual(26);
  });
});
