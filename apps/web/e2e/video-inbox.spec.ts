import type { BrowserContext } from '@playwright/test';
import { GUEST, mockIdentityApi, OWNER } from './auth/identity-mock';
import { expect, expectNoHorizontalScroll, test } from './fixtures';
import { expectNoA11yViolations, settle, smallTargets } from './screens/screen-helpers';
import { exportZip } from '../src/app/modules/videos/testing/instagram-export.fixture';

test.use({ serviceWorkers: 'block' });

test('keeps a text-only share through sign-in and lists it once after the confirmation', async ({
  context,
  page,
  request,
}) => {
  await mockIdentityApi(context);
  const manifest = await (await request.get('/manifest.webmanifest')).json();
  const { action, params, method } = manifest.share_target;
  expect(method).toBe('GET');
  const text = 'Assista https://youtu.be/video123?t=20&si=abc';
  const query = new URLSearchParams({
    [params.url]: '',
    [params.text]: text,
    [params.title]: 'Receita',
  });
  await page.goto(action + '?' + query);
  await expect(page).toHaveURL(
    /\/entrar\?next=%2Fvideos%2Fcompartilhar%3Fshare%3D[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
  );
  await page.reload();
  await page.getByLabel('E-mail').fill(OWNER.email);
  await page.getByLabel('Senha', { exact: true }).fill(OWNER.password);
  await page.getByRole('button', { name: 'Entrar', exact: true }).click();

  await expect(page).toHaveURL(/\/videos$/);
  const item = page.locator('.item-card');
  const question = page.getByRole('region', { name: 'Salvar este link?' });
  await expect(question).toContainText('https://www.youtube.com/watch?v=video123&t=20');
  await expect(page.locator('.empty-state')).toBeVisible();
  await page.reload();
  await expect(question).toBeVisible();
  await expect(item).toHaveCount(0);
  await expectNoHorizontalScroll(page);
  await question.getByRole('button', { name: 'Salvar link' }).click();
  await expect(question).toHaveCount(0);
  await expect(item).toHaveCount(1);
  await expect(item.getByRole('link', { name: 'Abrir' })).toHaveAttribute(
    'href',
    'https://www.youtube.com/watch?v=video123&t=20',
  );
  await expect(item).toContainText(text);
  await expectNoHorizontalScroll(page);
  await page.reload();
  await expect(item).toHaveCount(1);
});

test.describe('a guest', () => {
  const signIn = async (context: BrowserContext, permissions: string[]) => {
    const identity = await mockIdentityApi(context);
    identity.guests.push({
      ...GUEST,
      id: '00000000-0000-4000-8000-000000000051',
      createdAt: '2026-10-19T15:00:00Z',
      disabledAt: null,
      permissions,
    });
    identity.loggedIn = true;
    identity.role = 'guest';
  };
  const LINK = 'https://youtu.be/video123';
  const SHARED = `/videos/compartilhar?text=${encodeURIComponent(LINK)}`;

  test('who opens the inbox by its address goes to Início, where it has no card', async ({
    context,
    page,
  }) => {
    await signIn(context, ['module:tv', 'tv:control']);
    await page.goto('/videos');
    await expect(page).toHaveURL(/\/$/);
    await expect(page.locator('article[data-module="tv"]')).toBeVisible();
    await expect(page.locator('article[data-module="videos"]')).toHaveCount(0);
  });

  test('without a PC is told that a shared link has nowhere to open', async ({ context, page }) => {
    await signIn(context, ['module:tv', 'tv:control']);
    await page.goto(SHARED);
    await expect(
      page.getByRole('heading', { level: 1, name: 'Não há onde abrir isto aqui.' }),
    ).toBeVisible();
    await expect(page).toHaveURL(/\/videos\/compartilhar$/);
    expect(await page.evaluate(() => sessionStorage.length)).toBe(0);
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
      await settle(page);
      expect(await smallTargets(page)).toEqual([]);
      await expectNoA11yViolations(page);
    }
    await expectNoHorizontalScroll(page);
    await page.getByRole('link', { name: 'Ir para o Início' }).click();
    await expect(page).toHaveURL(/\/$/);
  });

  test('with a PC is asked whether a shared link goes there', async ({ context, page }) => {
    await signIn(context, ['module:pc']);
    await page.goto(SHARED);
    await expect(page.getByRole('textbox', { name: 'Texto compartilhado' })).toHaveValue(LINK);
    await expect(page.getByRole('button', { name: 'Enviar para o PC' })).toBeVisible();
    expect(await page.evaluate(() => sessionStorage.length)).toBe(0);
  });
});

test('imports the Instagram export links file once, even when chosen twice', async ({
  context,
  page,
}) => {
  const identity = await mockIdentityApi(context);
  identity.loggedIn = true;
  const links = {
    schema: 'uniover.instagram-links/v1',
    itens: [
      {
        data_utc: '2026-01-02T12:00:00.000000Z',
        url: 'https://www.instagram.com/reel/AbCdE12345x/',
        texto: 'Receita de pão inventada',
        autor_original: 'perfil.ficticio',
      },
      {
        data_utc: '2026-02-03T13:00:00.000000Z',
        url: 'https://www.instagram.com/p/ZyXwV98765q/',
        texto: '',
        autor_original: '',
      },
    ],
  };
  const file = {
    name: 'links.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(links)),
  };

  await page.goto('/videos');
  const input = page.locator('input[type=file]');
  await input.setInputFiles(file);
  await expect(page.locator('app-video-inbox-page .notice')).toContainText('2 novos, 0 já estavam');
  const items = page.locator('.item-card');
  await expect(items).toHaveCount(2);
  await expect(items.last()).toContainText('@perfil.ficticio');
  await expectNoHorizontalScroll(page);

  await input.setInputFiles(file);
  await expect(page.locator('app-video-inbox-page .notice')).toContainText('0 novos, 2 já estavam');
  await page.reload();
  await expect(items).toHaveCount(2);
});

test('imports the Instagram export zip read on the device', async ({ context, page }) => {
  const identity = await mockIdentityApi(context);
  identity.loggedIn = true;
  const zip = Buffer.from(await (await exportZip()).arrayBuffer());

  await page.goto('/videos');
  await page
    .locator('input[type=file]')
    .setInputFiles({ name: 'instagram.zip', mimeType: 'application/zip', buffer: zip });
  await expect(page.locator('app-video-inbox-page .notice')).toContainText('2 novos, 1 já estavam');
  await expect(page.locator('.item-card')).toHaveCount(2);
  await expect(page.locator('.item-card').first()).toContainText('Treino é top');
});

test('previews an Instagram reel through an external link without loading Instagram', async ({
  context,
  page,
}) => {
  const identity = await mockIdentityApi(context);
  identity.loggedIn = true;
  const external: string[] = [];
  await context.route(/^https?:\/\/([^/]+\.)?instagram\.com\//, (route) => {
    external.push(route.request().url());
    return route.abort();
  });
  await page.goto('/videos?url=https://www.instagram.com/reel/AbCdE12345x/?igsh=tracking');
  await page.getByRole('button', { name: 'Salvar link' }).click();
  const card = page.locator('.item-card');
  await card.getByRole('button', { name: 'Mais opções' }).click();
  const preview = card.getByRole('button', { name: 'Pré-visualizar' });
  await expect(preview).toHaveAttribute('aria-expanded', 'false');
  await preview.click();
  await expect(preview).toHaveAttribute('aria-expanded', 'true');

  const player = card.locator('app-video-player');
  await expect(player.getByText('Somente Instagram')).toBeVisible();
  const link = player.getByRole('link', { name: 'Abrir no Instagram (abre em nova aba)' });
  await expect(link).toHaveAttribute('href', 'https://www.instagram.com/reel/AbCdE12345x/');
  await expect(link).toHaveAttribute('target', '_blank');
  await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  await expect(player.locator('iframe')).toHaveCount(0);
  await link.focus();
  await expect(link).toBeFocused();
  await expectNoHorizontalScroll(page);

  await preview.click();
  await expect(player).toHaveCount(0);
  await expect(card.getByLabel('Decisão do item')).toHaveValue('pending');
  expect(external).toEqual([]);
});

test('triages filtered links with the keyboard and restores a discarded link', async ({
  context,
  page,
}) => {
  const identity = await mockIdentityApi(context);
  identity.loggedIn = true;
  await page.goto('/videos');
  const input = page.getByRole('textbox', { name: 'Link do vídeo' });
  for (const code of ['first', 'second']) {
    await input.fill(`https://youtu.be/${code}`);
    await page.getByRole('button', { name: 'Salvar', exact: true }).click();
    await expect(input).toHaveValue('');
  }

  const first = page.locator('.item-card').filter({ hasText: 'watch?v=first' });
  const second = page.locator('.item-card').filter({ hasText: 'watch?v=second' });
  const decision = (card: typeof first) => card.getByLabel('Decisão do item');
  await second.focus();
  await page.keyboard.press('j');
  await expect(first).toBeFocused();
  await page.keyboard.press('t');
  await expect(decision(first)).toHaveValue('transcribe');
  await page.keyboard.press('v');
  await page.keyboard.press('x');
  await expect(first.locator('.use-tag')).toHaveText(['Vídeo', 'Texto']);
  await first.getByRole('button', { name: 'Mais opções' }).click();
  await expect(first.getByRole('button', { name: 'Vídeo' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(first.getByRole('button', { name: 'Texto' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await page.keyboard.press('k');
  await expect(second).toBeFocused();
  await page.keyboard.press('m');
  await expect(decision(second)).toHaveValue('keep');
  await page.keyboard.press('l');
  await expect(second).toHaveCount(0);

  await page.reload();
  await page.getByRole('button', { name: 'Filtros e Decisões' }).click();
  await page.getByLabel('Filtrar por decisão').selectOption('trash');
  await expect(decision(second)).toHaveValue('trash');
  await second.focus();
  await page.keyboard.press('0');
  await expect(second).toHaveCount(0);
  await page.getByLabel('Filtrar por decisão').selectOption('pending');
  await expect(decision(second)).toHaveValue('pending');
  const search = page.getByRole('searchbox');
  await search.press('t');
  await expect(search).toHaveValue('t');
  await search.clear();
  await expect(decision(second)).toHaveValue('pending');
  await expectNoHorizontalScroll(page);
});

test('restores pasted decision text with use flags and clip ranges', async ({ context, page }) => {
  const identity = await mockIdentityApi(context);
  identity.loggedIn = true;
  await page.goto('/videos?url=https://youtu.be/clip-example');
  await page.getByRole('button', { name: 'Salvar link' }).click();
  const card = page.locator('.item-card');
  await card.getByRole('button', { name: 'Mais opções' }).click();
  const decision = card.getByLabel('Decisão do item');
  const clips = card.getByLabel('Trechos em segundos');
  await decision.selectOption('keep');
  await card.getByRole('button', { name: 'Texto' }).click();
  await expect(card.getByRole('button', { name: 'Texto' })).toHaveAttribute('aria-pressed', 'true');
  await clips.fill('0-12.50, 20-30');
  await clips.blur();
  await expect(clips).toHaveValue('0-12.5, 20-30');
  await page.getByRole('button', { name: 'Filtros e Decisões' }).click();
  await page.getByText('Copiar ou restaurar decisões').click();
  await page.getByRole('button', { name: 'Copiar decisões' }).click();
  const text = page.getByLabel('Decisões em texto');
  const saved = await text.inputValue();
  expect(saved).toContain(
    'MANTER SEM TRANSCREVER (1): https://www.youtube.com/watch?v=clip-example',
  );
  expect(saved).toContain('USAR O TEXTO (1): https://www.youtube.com/watch?v=clip-example');
  expect(saved).toContain(
    'TRECHOS (1): https://www.youtube.com/watch?v=clip-example 0:00.0-0:12.5, 0:20.0-0:30.0',
  );

  await decision.selectOption('pending');
  await card.getByRole('button', { name: 'Texto' }).click();
  await clips.clear();
  await clips.blur();
  await text.fill('');
  await text.fill(saved);
  await page.getByRole('button', { name: 'Restaurar decisões' }).click();
  await expect(decision).toHaveValue('keep');
  await expect(card.getByRole('button', { name: 'Texto' })).toHaveAttribute('aria-pressed', 'true');
  await expect(clips).toHaveValue('0-12.5, 20-30');
});

test('a failure in a card far down the list is told where the person is', async ({
  context,
  page,
}) => {
  (await mockIdentityApi(context)).loggedIn = true;
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: () => Promise.reject(new Error('denied')) },
    });
  });
  await page.goto('/videos');
  const itens = Array.from({ length: 8 }, (_, at) => ({
    data_utc: `2026-01-0${at + 1}T12:00:00.000000Z`,
    url: `https://www.instagram.com/reel/AbCdE1234${at}x/`,
    texto: 'Legenda inventada e comprida. '.repeat(20),
    autor_original: '',
  }));
  await page.locator('input[type=file]').setInputFiles({
    name: 'links.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ schema: 'uniover.instagram-links/v1', itens })),
  });
  const last = page.locator('.item-card').last();
  await expect(page.locator('.item-card')).toHaveCount(8);

  // A long caption takes three lines until the person asks for the rest.
  const title = last.locator('.item-title');
  const cut = (await title.boundingBox())!.height;
  expect(cut).toBeLessThan(80);
  await last.getByRole('button', { name: 'Mais opções' }).click();
  await expect.poll(async () => (await title.boundingBox())!.height).toBeGreaterThan(cut * 2);

  await last.getByRole('button', { name: 'Copiar link' }).click();
  const notice = page.getByRole('alert');
  await expect(notice).toHaveText('Não foi possível copiar o link.');
  await expect(notice).toBeInViewport({ ratio: 1 });
});

for (const scheme of ['light', 'dark'] as const) {
  test(`the inbox and a shared text pass the touch and accessibility checks (${scheme})`, async ({
    context,
    page,
  }) => {
    const identity = await mockIdentityApi(context);
    identity.loggedIn = true;
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
    // The file input is hidden inside its label, which is the target.
    const targets = async () => (await smallTargets(page)).filter((it) => it !== 'input "" 1x1');

    await page.goto('/videos?url=https://www.instagram.com/reel/AbCdE12345xAbCdE12345x/');
    await page.getByRole('button', { name: 'Salvar link' }).click();
    const card = page.locator('.item-card');
    await expect(card).toHaveCount(1);
    await expect(page.locator('app-video-inbox-page .notice')).toBeVisible();
    await page.getByRole('button', { name: 'Filtros e Decisões' }).click();
    await page.getByText('Copiar ou restaurar decisões').click();
    await card.getByRole('button', { name: 'Mais opções' }).click();
    await card.getByRole('button', { name: 'Pré-visualizar' }).click();
    await card.getByRole('button', { name: 'Texto' }).click();
    await settle(page);
    expect(await targets()).toEqual([]);
    await expectNoA11yViolations(page);
    await expectNoHorizontalScroll(page);

    // The page keeps one side margin, the one of the shell.
    const box = (await page.locator('.add-section').boundingBox())!;
    expect(box.x).toBeCloseTo(16, 0);

    // On the narrowest phone a long address ends in an ellipsis instead of widening the card.
    await page.setViewportSize({ width: 360, height: 740 });
    const narrow = (await card.boundingBox())!;
    expect(narrow.x + narrow.width).toBeLessThanOrEqual(360 - 15.5);

    await page.goto('/videos/compartilhar?text=Lista%20de%20compras');
    await expect(page.getByRole('button', { name: 'Enviar para o PC' })).toBeVisible();
    await settle(page);
    expect(await targets()).toEqual([]);
    await expectNoA11yViolations(page);
  });
}
