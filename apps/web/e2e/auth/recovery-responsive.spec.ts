import { expect, expectNoHorizontalScroll, test } from '../fixtures';
import { mockIdentityApi } from './identity-mock';

test.use({ serviceWorkers: 'block' });

for (const width of [280, 320]) {
  test(`pedido de recuperação cabe na tela de ${width} px`, async ({ page, context }) => {
    await mockIdentityApi(context);
    await page.setViewportSize({ width, height: 568 });
    await page.goto('/recuperar-senha');
    await expect(page.getByRole('heading', { name: 'Recuperar Senha' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Enviar Link' })).toBeVisible();
    const back = page.getByRole('link', { name: 'Voltar para Entrar' });
    await expect(back).toBeVisible();
    expect((await back.boundingBox())!.height).toBeGreaterThanOrEqual(48);
    await expectNoHorizontalScroll(page);
  });

  test(`redefinição tira o segredo do endereço e cabe em ${width} px`, async ({
    page,
    context,
  }) => {
    await mockIdentityApi(context);
    await page.setViewportSize({ width, height: 568 });
    await page.goto(`/redefinir-senha#token=${'a'.repeat(43)}`);
    await expect(page.getByRole('heading', { name: 'Escolher Nova Senha' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Salvar Nova Senha' })).toBeVisible();
    expect(new URL(page.url()).hash).toBe('');
    await expectNoHorizontalScroll(page);
  });
}

test('sem e-mail de recuperação, a mensagem e o botão de voltar continuam legíveis', async ({
  page,
  context,
}) => {
  await mockIdentityApi(context);
  await context.route('**/api/v1/identity/auth/password/recovery/availability', (route) =>
    route.fulfill({ json: { enabled: false } }),
  );
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto('/recuperar-senha');
  await expect(page.getByText('ainda não está disponível')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Voltar para Entrar' })).toBeVisible();
  await expectNoHorizontalScroll(page);
});

test('uma renovação recusada mais tarde não tira a pessoa da troca de senha', async ({
  page,
  context,
}) => {
  await mockIdentityApi(context);
  // A primeira confirmação da sessão fica sem resposta útil; a seguinte é recusada, porque não há sessão.
  await context.route(
    '**/api/v1/identity/auth/refresh',
    (route) => route.fulfill({ status: 503, json: {} }),
    { times: 1 },
  );
  const unconfirmed = page.waitForResponse((answer) => answer.url().endsWith('/auth/refresh'));
  await page.goto(`/redefinir-senha#token=${'a'.repeat(43)}`);
  expect((await unconfirmed).status()).toBe(503);
  await page.getByLabel('Nova senha', { exact: true }).fill('nova-senha-segura');

  const refused = page.waitForResponse((answer) => answer.url().endsWith('/auth/refresh'));
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  expect((await refused).status()).toBe(401);
  await page.waitForTimeout(500);
  await expect(page.getByLabel('Nova senha', { exact: true })).toHaveValue('nova-senha-segura');
  const address = new URL(page.url());
  expect(address.pathname + address.search + address.hash).toBe('/redefinir-senha');
});
