import { GUEST, mockIdentityApi, OWNER } from './auth/identity-mock';
import { expect, expectNoHorizontalScroll, test } from './fixtures';
import { exportZip } from '../src/app/modules/videos/testing/instagram-export.fixture';

test.use({ serviceWorkers: 'block' });

test('keeps a text-only share through sign-in and lists it once after reload', async ({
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
    /\/entrar\?next=%2Fvideos%3Fshare%3D[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
  );
  await page.reload();
  await page.getByLabel('E-mail').fill(OWNER.email);
  await page.getByLabel('Senha', { exact: true }).fill(OWNER.password);
  await page.getByRole('button', { name: 'Entrar', exact: true }).click();

  await expect(page).toHaveURL(/\/videos$/);
  const item = page.locator('.item-card');
  await expect(item).toHaveCount(1);
  await expect(item.getByRole('link', { name: 'Abrir' })).toHaveAttribute(
    'href',
    'https://www.youtube.com/watch?v=video123&t=20',
  );
  await expect(item).toContainText(text);
  await expectNoHorizontalScroll(page);
  await page.reload();
  await expect(item).toHaveCount(1);
  await item.getByRole('button', { name: /Excluir link/ }).click();
  await expect(page.getByText('Nenhum link na caixa ainda')).toBeVisible();
});

test('redirects a guest without video permission from the inbox to the home page', async ({
  context,
  page,
}) => {
  const identity = await mockIdentityApi(context);
  identity.guests.push({
    ...GUEST,
    id: '00000000-0000-4000-8000-000000000051',
    createdAt: '2026-10-19T15:00:00Z',
    disabledAt: null,
    permissions: ['module:tv', 'tv:control'],
  });
  identity.loggedIn = true;
  identity.role = 'guest';

  await page.goto('/videos');

  await expect(page).toHaveURL('/');
  await expect(page.locator('app-home-page')).toBeVisible();
  await expect(page.locator('app-video-inbox-page')).toBeHidden();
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
