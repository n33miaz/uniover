import AxeBuilder from '@axe-core/playwright';
import { Page } from '@playwright/test';
import { mockIdentityApi } from '../auth/identity-mock';
import { expect, expectNoHorizontalScroll, screenshot, test } from '../fixtures';
import { TvMock, emitSse, installFakeEventSource, mockTvApi, waitForTvStream } from './tv-mock';

// A API é simulada pelas rotas do Playwright, que não enxergam o que passa pelo service worker.
test.use({ serviceWorkers: 'block' });

let tv: TvMock;

const bar = (page: Page) => page.getByRole('dialog', { name: 'Teclado' });
const field = (page: Page) => page.getByLabel('Texto para a TV');
const key = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const state = (page: Page) => bar(page).locator('.field');
const texts = () => tv.requests.filter((r) => r.path === '/text').map((r) => r.body?.['text']);

test.beforeEach(async ({ context, page }) => {
  const identity = await mockIdentityApi(context);
  identity.loggedIn = true;
  tv = await mockTvApi(context, identity);
  await installFakeEventSource(page);
});

async function openTv(page: Page, path = '/tv') {
  await page.goto(path);
  await waitForTvStream(page, tv);
  await emitSse(page, 'tv.state', tv.state);
  await emitSse(page, 'tv.shortcuts', tv.shortcuts);
  await expect(key(page, 'Voltar')).toBeEnabled();
}

/** O texto que se vê na barra, fora o que é só do leitor de tela, com os espaços juntados. */
const visibleText = (page: Page) =>
  bar(page).evaluate((element) => {
    const copy = element.cloneNode(true) as HTMLElement;
    copy.querySelectorAll('.ui-visually-hidden').forEach((hidden) => hidden.remove());
    return copy.textContent.replace(/\s+/g, ' ').trim();
  });

const close = (page: Page) =>
  bar(page).getByRole('button', { name: 'Pronto, fechar', exact: true });

const SIZES = [
  { name: 'celular', width: 390, height: 664 },
  { name: 'computador', width: 1280, height: 800 },
];

for (const { name, ...viewport } of SIZES) {
  test(`uma sessão inteira de digitação (${name}): abrir a busca, digitar, escolher e fechar`, async ({
    page,
  }, info) => {
    await page.setViewportSize(viewport);
    await openTv(page);
    // Nenhum campo aberto na TV ainda: o texto espera, e a barra mostra Pronto e o motivo.
    tv.commandFailure = {
      status: 502,
      kind: 'command-failed',
      extra: { agentError: 'text_field_closed' },
    };
    await key(page, 'Teclado').click();
    await expect(field(page)).toBeFocused();
    await page.keyboard.type('bat');
    await expect(state(page)).toHaveAttribute('data-state', 'trouble');
    await expect(bar(page).getByRole('status')).toHaveText('Abra um campo de texto na TV.');
    expect(await visibleText(page)).toBe('Pronto Abra um campo de texto na TV.');
    await expect(page.locator('.tv-notice.shown')).toHaveCount(0);
    await screenshot(page, `test-results/tv-typing-trouble-${name}-${info.project.name}.png`);

    // Com a barra aberta o OK do controle abre o campo na TV, e o texto chega sozinho.
    tv.commandFailure = null;
    await key(page, 'OK').click();
    await expect.poll(() => tv.keysSent()).toEqual(['OK']);
    await expect(field(page)).toBeFocused();
    await expect(state(page)).toHaveAttribute('data-state', 'sent', { timeout: 10_000 });
    expect(texts().at(-1)).toBe('bat');
    // Com o texto chegando à TV, a única palavra na tela é a do botão.
    expect(await visibleText(page)).toBe('Pronto');

    await page.keyboard.type('man');
    await expect.poll(() => texts().at(-1)).toBe('batman');
    await expect(state(page)).toHaveAttribute('data-state', 'sent');
    await screenshot(page, `test-results/tv-typing-sent-${name}-${info.project.name}.png`);
    const axe = await new AxeBuilder({ page }).analyze();
    expect(axe.violations.filter((v) => ['serious', 'critical'].includes(v.impact ?? ''))).toEqual(
      [],
    );

    // As teclas seguem valendo, e nenhuma tira o foco do campo nem fecha a barra.
    const before = tv.keysSent().length;
    for (const button of ['Aumentar o volume', 'Voltar']) await key(page, button).click();
    await expect.poll(() => tv.keysSent().slice(before)).toEqual(['VOLUME_UP', 'BACK']);
    await expect(field(page)).toBeFocused();

    await bar(page).getByRole('button', { name: 'Limpar' }).click();
    await expect.poll(() => texts().at(-1)).toBe('');
    await expect(field(page)).toBeFocused();
    await expect(bar(page).getByRole('button', { name: 'Limpar' })).toHaveCount(0);

    // Enter manda o que falta e larga o campo (é o que fecha o teclado do aparelho); nenhuma tecla vai para a TV.
    const keys = tv.keysSent().length;
    await page.keyboard.type('up');
    await page.keyboard.press('Enter');
    await expect.poll(() => texts().at(-1)).toBe('up');
    await expect(field(page)).not.toBeFocused();
    expect(tv.keysSent()).toHaveLength(keys);

    await page.keyboard.press('Escape');
    await expect(bar(page)).toHaveCount(0);
    await expect(key(page, 'Teclado')).toBeFocused();
  });
}

test('o campo já tem o foco quando o toque no Teclado termina, na mesma tarefa', async ({
  page,
}) => {
  await openTv(page);
  const focused = await key(page, 'Teclado').evaluate((button: HTMLButtonElement) => {
    button.click();
    return document.activeElement?.getAttribute('aria-label');
  });
  expect(focused).toBe('Texto para a TV');
});

test('aberta pelo endereço a barra aparece sem foco, e o toque no campo o põe', async ({
  page,
}) => {
  await openTv(page, '/tv/teclado');
  await expect(bar(page)).toBeVisible();
  await expect(field(page)).not.toBeFocused();
  await field(page).click();
  await expect(field(page)).toBeFocused();
  await close(page).click();
  await expect(key(page, 'Teclado')).toBeFocused();
});

test('colar com quebras de linha, tabulação e mais de 200 caracteres põe no campo só o que cabe', async ({
  page,
}) => {
  await openTv(page);
  await key(page, 'Teclado').click();
  await page.keyboard.insertText('um\ndois\ttrês ');
  await expect(field(page)).toHaveValue('um dois três ');
  await page.keyboard.insertText('😀'.repeat(230));
  const full = 'um dois três ' + '😀'.repeat(187);
  await expect(field(page)).toHaveValue(full);
  await expect.poll(() => texts().at(-1)).toBe(full);
  expect(await visibleText(page)).toBe('Pronto');
});

for (const size of [
  { width: 320, height: 568 },
  { width: 390, height: 664 },
  { width: 664, height: 390 },
  { width: 1280, height: 800 },
]) {
  test(`a barra cabe em ${size.width}x${size.height} e não cobre tecla nenhuma do controle`, async ({
    page,
  }, info) => {
    await page.setViewportSize(size);
    await openTv(page);
    await key(page, 'Teclado').click();
    await page.keyboard.type('um texto comprido que passa da largura do campo');
    await expect(state(page)).toHaveAttribute('data-state', 'sent');
    await bar(page).evaluate((element) =>
      Promise.all(
        element.parentElement!.getAnimations({ subtree: true }).map((entry) => entry.finished),
      ),
    );
    await expectNoHorizontalScroll(page);
    const box = (await bar(page).boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(size.width);
    for (const target of [
      field(page),
      bar(page).getByRole('button', { name: 'Limpar' }),
      close(page),
    ]) {
      const area = (await target.boundingBox())!;
      expect(area.width).toBeGreaterThanOrEqual(44);
      expect(area.height).toBeGreaterThanOrEqual(44);
    }
    const fontSize = await field(page).evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
    expect(fontSize).toBeGreaterThanOrEqual(16);
    const covered = await page.locator('app-tv-control button, app-tv-control .pager').evaluateAll(
      (elements, bottom) =>
        elements
          .filter((el) => el.getClientRects().length > 0)
          .map((el) => el.getBoundingClientRect())
          .filter((rect) => rect.top < bottom && rect.bottom > 0).length,
      box.y + box.height,
    );
    expect(covered).toBe(0);
    await screenshot(
      page,
      `test-results/tv-typing-${size.width}x${size.height}-${info.project.name}.png`,
    );
  });
}

for (const way of ['toque', 'Enter', 'Space']) {
  test(`a tecla Teclado fecha a barra aberta e a abre de novo (${way})`, async ({ page }) => {
    await openTv(page);
    const teclado = key(page, 'Teclado');
    const tap = () => (way === 'toque' ? teclado.click() : teclado.press(way));

    await tap();
    await expect(field(page)).toBeFocused();
    await page.keyboard.type('bat');
    await tap();
    await expect(teclado).toHaveAttribute('aria-expanded', 'false');
    await expect(teclado).toBeFocused();
    await expect(bar(page)).toHaveCount(0);
    await expect.poll(() => texts().at(-1)).toBe('bat');
    if (way === 'toque') {
      expect(await teclado.evaluate((el) => el.matches(':focus-visible'))).toBe(false);
    }

    await tap();
    await expect(teclado).toHaveAttribute('aria-expanded', 'true');
    await expect(field(page)).toBeFocused();
  });
}

test('toques seguidos na tecla Teclado, com a barra ainda saindo, deixam uma barra só', async ({
  page,
}) => {
  await openTv(page);
  await key(page, 'Teclado').click();
  await expect(field(page)).toBeFocused();
  // Fechar e abrir na mesma tarefa: a barra anterior ainda está na animação de saída.
  await key(page, 'Teclado').evaluate((button: HTMLButtonElement) => {
    button.click();
    button.click();
  });
  await expect(page.locator('app-tv-keyboard')).toHaveCount(1);
  await expect(field(page)).toBeFocused();
  await expect(key(page, 'Teclado')).toHaveAttribute('aria-expanded', 'true');
});

test('aberta pelo endereço, o primeiro toque na tecla Teclado fecha a barra', async ({ page }) => {
  await openTv(page, '/tv/teclado');
  await expect(bar(page)).toBeVisible();
  await key(page, 'Teclado').click();
  await expect(bar(page)).toHaveCount(0);
});

test('com menos movimento a barra entra e sai sem animação', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await openTv(page);
  await key(page, 'Teclado').click();
  const running = await page
    .locator('app-tv-keyboard')
    .evaluate((element) => element.getAnimations({ subtree: true }).length);
  expect(running).toBe(0);
});
