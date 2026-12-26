import { join } from 'node:path';
import { mockIdentityApi } from '../auth/identity-mock';
import { expect, expectNoHorizontalScroll, screenshot, test } from '../fixtures';
import { expectNoA11yViolations, settle, smallTargets } from '../screens/screen-helpers';

// A API é simulada pelas rotas do Playwright, que não enxergam o que passa pelo service worker.
test.use({ serviceWorkers: 'block' });

test('trocar a senha pede o código do autenticador e guarda o que foi digitado', async ({
  page,
  context,
}, info) => {
  const identity = await mockIdentityApi(context);
  identity.loggedIn = true;
  const bodies: Record<string, string>[] = [];
  // Depois do mock da conta: a rota registrada por último vence.
  await context.route('**/api/v1/identity/me/password', async (route) => {
    const body = route.request().postDataJSON() as Record<string, string>;
    bodies.push(body);
    if (body['totpCode'] === '123456') return route.fulfill({ status: 204 });
    const [status, type] = body['totpCode']
      ? [401, 'second-factor-invalid']
      : [428, 'second-factor-required'];
    return route.fulfill({
      status,
      contentType: 'application/problem+json',
      body: JSON.stringify({ type: `https://uniover.app/problems/${type}`, title: type, status }),
    });
  });

  await page.setViewportSize({ width: 320, height: 664 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/ajustes/seguranca');
  const panel = page.locator('app-password-section');
  const code = panel.getByLabel('Código do aplicativo autenticador');
  const save = panel.getByRole('button', { name: 'Salvar Nova Senha' });
  await panel.getByText('Trocar a Senha', { exact: true }).click();
  await panel.getByLabel('Senha atual').fill('senha-de-hoje');
  await panel.getByLabel('Nova senha', { exact: true }).fill('senha-nova-de-teste');
  await panel.getByLabel('Repita a nova senha').fill('senha-nova-de-teste');
  await expect(code).toHaveCount(0);
  await save.click();

  await expect(code).toBeFocused();
  await expect(code).toHaveAttribute('autocomplete', 'one-time-code');
  await expect(code).toHaveAttribute('inputmode', 'numeric');
  await expect(panel.getByLabel('Senha atual')).toHaveValue('senha-de-hoje');
  await expect(panel.getByLabel('Repita a nova senha')).toHaveValue('senha-nova-de-teste');

  await panel.getByRole('button', { name: 'Usar um código de recuperação' }).click();
  await expect(panel.getByLabel('Código de recuperação')).toBeFocused();
  await panel.getByRole('button', { name: 'Usar o código do aplicativo' }).click();
  await code.fill('000000');
  await save.click();
  await expect(panel.getByText('Código inválido ou já usado. Digite outro.')).toBeVisible();
  await expect(code).toBeFocused();
  await expect(code).toHaveValue('');
  await settle(page);
  await expectNoHorizontalScroll(page);
  await screenshot(
    page,
    join(process.env['PASSWORD_SHOTS'] ?? 'test-results', `senha-codigo-${info.project.name}.png`),
    { fullPage: true },
  );
  expect(await smallTargets(page)).toEqual([]);
  await expectNoA11yViolations(page);

  await code.fill('123 456');
  await save.click();
  await expect(panel.getByRole('status')).toContainText('Senha alterada');
  await expect(code).toHaveCount(0);
  // O código recusado foi enviado uma vez só, embora a resposta seja um 401.
  expect(bodies.map((body) => body['totpCode'])).toEqual([undefined, '000000', '123456']);
});
