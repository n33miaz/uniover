import { Page } from '@playwright/test';
import { IdentityMock, OWNER, mockIdentityApi } from '../auth/identity-mock';
import { expect, test } from '../fixtures';
import { settle } from '../screens/screen-helpers';
import { TvMock, emitSse, installFakeEventSource, mockTvApi, waitForTvStream } from './tv-mock';

// A API é simulada pelas rotas do Playwright, que não enxergam o que passa pelo service worker.
test.use({ serviceWorkers: 'block' });

let identity: IdentityMock;
let tv: TvMock;

test.beforeEach(async ({ context, page }) => {
  identity = await mockIdentityApi(context);
  tv = await mockTvApi(context, identity);
  await installFakeEventSource(page);
});

async function signIn(page: Page) {
  await page.goto('/entrar');
  await page.getByLabel('E-mail').fill(OWNER.email);
  await page.getByLabel('Senha', { exact: true }).fill(OWNER.password);
  await page.getByRole('button', { name: 'Entrar', exact: true }).click();
  await expect(page).toHaveURL(/\/$/);
}

/** Entra e abre /tv. */
async function openTv(page: Page) {
  await signIn(page);
  await page.goto('/tv');
  await waitForTvStream(page, tv);
  await emitSse(page, 'tv.state', tv.state);
  await emitSse(page, 'tv.shortcuts', tv.shortcuts);
  await expect(page.getByRole('button', { name: 'OK', exact: true })).toBeVisible();
  await settle(page);
}

const keyButton = (page: Page, name: string) => page.getByRole('button', { name, exact: true });

test.describe('aviso passageiro', () => {
  const line = (page: Page) => page.locator('.tv-notice');
  const label = (page: Page) => page.locator('.tv-notice.shown .label');

  /** Três teclas que o PC descartou por atraso: a falha que vira só um aviso (as outras abrem a folha de ajuda). */
  async function loseKeys(page: Page) {
    tv.commandFailure = {
      status: 502,
      kind: 'command-failed',
      extra: { agentError: 'expired' },
    };
    for (let i = 0; i < 3; i++) await keyButton(page, 'Mudo').click();
    await expect(label(page)).toHaveText('Toque de Novo');
  }

  test('o que deu certo só é falado', async ({ page }) => {
    await openTv(page);
    await page.getByRole('button', { name: 'Atalho 1', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: 'App aberto na TV.' })).toHaveCount(1);
    await expect(label(page)).toHaveCount(0);
  });

  test('fica abaixo do cabeçalho e dá lugar, no mesmo elemento, ao aviso que pede uma ação', async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await openTv(page);
    await loseKeys(page);
    const ring = (await page.locator('.ring').boundingBox())!;
    // Marca o elemento: se o aviso seguinte criasse outro, a marca sumiria.
    await line(page).evaluate((el) => (el.dataset['mark'] = 'first'));
    const head = (await page.locator('.head').boundingBox())!;
    const alone = (await line(page).boundingBox())!;
    expect(alone.y).toBeGreaterThanOrEqual(head.y + head.height);

    tv.state = { ...tv.state, agentOnline: false, connection: 'disconnected', volume: null };
    await emitSse(page, 'tv.state', tv.state);
    await expect(label(page)).toHaveText('Falha ao Conectar');
    await expect(line(page).getByRole('button', { name: 'Tentar', exact: true })).toBeVisible();
    await expect(line(page)).toHaveCount(1);
    await expect(line(page)).toHaveAttribute('data-mark', 'first');
    expect(await line(page).boundingBox()).toEqual(alone);
    expect(await page.locator('.ring').boundingBox()).toEqual(ring);
  });

  test('entra e sai por transição', async ({ page }) => {
    await openTv(page);
    await page.evaluate(() => {
      const w = window as unknown as { __runs: string[] };
      w.__runs = [];
      document.querySelector('.tv-notice')!.addEventListener('transitionrun', (event) => {
        w.__runs.push((event as TransitionEvent).propertyName);
      });
    });
    const runs = () =>
      page.evaluate(
        () =>
          (window as unknown as { __runs: string[] }).__runs.filter((name) => name === 'opacity')
            .length,
      );
    await loseKeys(page);
    await expect(line(page)).toHaveCSS('opacity', '1');
    expect(await runs()).toBe(1);
    // Depois do prazo dele o aviso sai pelo mesmo caminho, e o elemento fica vazio.
    await expect(label(page)).toHaveCount(0, { timeout: 10_000 });
    await expect.poll(runs).toBe(2);
    await expect(line(page)).toBeHidden();
    await expect(line(page).locator('.label')).toHaveCount(0);
  });

  test('com "reduzir movimento" o aviso aparece inteiro, sem nada em andamento', async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await openTv(page);
    await loseKeys(page);
    expect(
      await line(page).evaluate((el) => ({
        opacity: getComputedStyle(el).opacity,
        transition: getComputedStyle(el).transitionDuration,
        running: el.getAnimations({ subtree: true }).length,
      })),
    ).toEqual({ opacity: '1', transition: '0s', running: 0 });
  });
});
