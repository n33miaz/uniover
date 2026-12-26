import { Page } from '@playwright/test';
import { GUEST, IdentityMock, mockIdentityApi } from '../auth/identity-mock';
import { expect, expectNoHorizontalScroll, test } from '../fixtures';
import { expectNoA11yViolations, settle, smallTargets } from '../screens/screen-helpers';
import { installFakeEventSource, mockTvApi } from '../tv/tv-mock';
import { mockSystemApi } from '../system/system-mock';

// A API é simulada pelas rotas do Playwright, que não enxergam o que passa pelo service worker.
test.use({ serviceWorkers: 'block' });

const ONLY_ADMIN = 'só o administrador vê';

let mock: IdentityMock;

test.beforeEach(async ({ context, page }) => {
  mock = await mockIdentityApi(context);
  mock.loggedIn = true;
  await mockTvApi(context, mock);
  await installFakeEventSource(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
});

const search = (page: Page) => page.getByRole('searchbox', { name: 'Buscar nas Configurações' });

async function openList(page: Page): Promise<void> {
  await page.goto('/ajustes');
  await expect(page.getByRole('heading', { level: 1, name: 'Configurações' })).toBeVisible();
  await expect(search(page)).toBeVisible();
}

test.describe('Configurações fáceis de usar', () => {
  test('a marca aparece nas linhas do administrador e no topo da tela que elas abrem', async ({
    page,
  }) => {
    await openList(page);
    const marked = page.getByRole('link', { name: ONLY_ADMIN });
    await expect(marked).toHaveCount(4);
    await expect(page.getByRole('link', { name: /^Perfil/ })).not.toHaveAccessibleName(
      new RegExp(ONLY_ADMIN),
    );
    await page.getByRole('link', { name: /^Atividades/ }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Atividades' })).toBeVisible();
    await expect(page.locator('header').getByText('Admin', { exact: true })).toBeVisible();
  });

  test('a convidada não vê a marca nem acha telas do administrador', async ({ page }) => {
    mock.guests.push({
      id: '00000000-0000-4000-8000-000000000051',
      displayName: GUEST.displayName,
      email: GUEST.email,
      password: GUEST.password,
      createdAt: '2026-10-19T15:00:00Z',
      disabledAt: null,
    });
    mock.role = 'guest';
    await openList(page);
    await expect(page.getByText('Admin', { exact: true })).toHaveCount(0);
    await search(page).fill('sistema');
    await expect(page.locator('.results')).toHaveCount(0);
    await expect(page.getByText('Nada com esse nome')).toBeVisible();
  });

  test('a busca abre a tela já na opção, com o foco nela', async ({ page }) => {
    await openList(page);
    await search(page).fill('celular perdido');
    await page.getByRole('link', { name: /^Aparelhos com Acesso/ }).click();
    await expect(page).toHaveURL(/\/ajustes\/seguranca#sessions-title$/);
    const title = page.getByRole('heading', { level: 2, name: 'Aparelhos com Acesso' });
    await expect(title).toBeFocused();
    await expect(title).toBeInViewport();
  });

  test('só com o teclado: digitar e Enter levam ao primeiro resultado', async ({ page }) => {
    await openList(page);
    await search(page).focus();
    await page.keyboard.type('trocar senha');
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/ajustes\/seguranca#password-title$/);
    await expect(page.getByRole('heading', { level: 2, name: 'Senha' })).toBeFocused();
    // A opção está numa dobra, e chega aberta.
    await expect(page.getByLabel('Senha atual')).toBeVisible();
  });

  test('procurar o tema devolve a lista, com o seletor à vista', async ({ page }) => {
    await openList(page);
    await search(page).fill('modo escuro');
    await page.getByRole('link', { name: /^Tema/ }).click();
    await expect(search(page)).toHaveValue('');
    await expect(page.getByRole('radio', { name: 'Escuro' })).toBeInViewport();
  });

  for (const scheme of ['light', 'dark'] as const) {
    test(`a lista e a busca cabem em 360 px, no tema ${scheme}`, async ({ page }) => {
      await page.setViewportSize({ width: 360, height: 740 });
      await page.emulateMedia({ colorScheme: scheme });
      await openList(page);
      for (const typed of ['', 'tv', 'xyzzy']) {
        await search(page).fill(typed);
        await settle(page);
        await expectNoHorizontalScroll(page);
        expect(await smallTargets(page)).toEqual([]);
        await expectNoA11yViolations(page);
      }
    });
  }

  test('o título com a marca segue numa linha e no centro em 360 px', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 740 });
    for (const path of ['/ajustes/pessoas', '/ajustes/seguranca/siri', '/ajustes/sistema']) {
      await page.goto(path);
      const title = page.locator('app-page-top-bar h1');
      await expect(page.locator('header app-admin-mark')).toBeVisible();
      const room = await title.evaluate((h1) => {
        const box = h1.getBoundingClientRect();
        const mark = document.querySelector('header app-admin-mark')!.getBoundingClientRect();
        return {
          cut: h1.scrollWidth - h1.clientWidth,
          center: Math.abs(box.left + box.width / 2 - innerWidth / 2),
          gap: mark.left - box.right,
          right: innerWidth - mark.right,
        };
      });
      expect(room.cut, path).toBeLessThanOrEqual(0);
      expect(room.center, path).toBeLessThanOrEqual(1);
      expect(room.gap, path).toBeGreaterThanOrEqual(0);
      expect(room.right, path).toBeGreaterThanOrEqual(8);
    }
  });

  test('ligar um interruptor do Sistema confirma onde a pessoa está', async ({ context, page }) => {
    await mockSystemApi(context, mock);
    // A confirmação com a passkey tem os seus próprios testes: aqui ela já foi feita.
    mock.stepUpValid = true;
    await page.goto('/ajustes/sistema#system-home-title');
    const first = page.locator('details:has(#system-home-title) .switch-line').first();
    await expect(first).toBeVisible();
    await first.click();
    await expect(page.getByText('Configuração salva.')).toBeInViewport();
  });
});
