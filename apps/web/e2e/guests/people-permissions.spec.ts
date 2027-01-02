import { BrowserContext, Page } from '@playwright/test';
import { dropConnection, failWith } from '../auth/entry-helpers';
import { GUEST, IdentityMock, MockGuest, mockIdentityApi } from '../auth/identity-mock';
import { mockClimateApi } from '../climate-mock';
import { mockFamilyApi } from '../family/family-mock';
import { expect, expectNoHorizontalScroll, screenshot, test } from '../fixtures';
import { bringModule } from '../home/open-module';
import { expectNoA11yViolations, settle, smallTargets } from '../screens/screen-helpers';
import { installFakeEventSource, mockTvApi } from '../tv/tv-mock';
import { ROOM, installFakeVacuum } from '../vacuum-mock';

// A API é simulada pelas rotas do Playwright, que não enxergam o que passa pelo service worker.
test.use({ serviceWorkers: 'block' });

let mock: IdentityMock;

test.beforeEach(async ({ context }) => {
  mock = await mockIdentityApi(context);
  // Sessão do administrador já aberta: a tela abre direto. A confirmação com a passkey está em vigor em quase todo
  // teste daqui (o WebKit não tem autenticador virtual); os testes do diálogo a desligam de propósito.
  mock.loggedIn = true;
  mock.stepUpValid = true;
});

const TV_SUMMARY = 'Controlar a TV · Desligar a TV · Abrir apps';

const BRUNO: MockGuest = {
  id: '00000000-0000-4000-8000-0000000000a1',
  displayName: 'Bruno',
  email: 'bruno@exemplo.com',
  password: 'x',
  createdAt: '2026-10-10T10:00:00Z',
  disabledAt: null,
};
const RAPHAEL: MockGuest = {
  id: '00000000-0000-4000-8000-0000000000a2',
  displayName: 'Raphael',
  email: 'raphael@exemplo.com',
  password: 'x',
  createdAt: '2026-10-12T10:00:00Z',
  disabledAt: null,
  permissions: ['module:training'],
};
const CARLA: MockGuest = {
  id: '00000000-0000-4000-8000-0000000000a3',
  displayName: 'Carla',
  email: 'carla@exemplo.com',
  password: 'x',
  createdAt: '2026-10-05T10:00:00Z',
  disabledAt: '2026-10-12T10:00:00Z',
};

/** Três pessoas (uma revogada), um convite com a TV e outro só com o Treino. */
function seed(): void {
  mock.guests.push({ ...BRUNO }, { ...RAPHAEL }, { ...CARLA });
  mock.seedInvite('Alice');
  mock.seedInvite('Dani', ['module:training']);
}

async function open(page: Page): Promise<void> {
  // Movimento reduzido: o axe e os testes veem a tela já parada (o executor da CI é lento).
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/ajustes/pessoas');
  await expect(page.getByRole('heading', { level: 1, name: 'Pessoas' })).toBeVisible();
}

const permissionPuts = () => mock.requests.filter((r) => r.method === 'PUT');

test.describe('Pessoas: a lista', () => {
  test('quem tem acesso vem primeiro, depois os convites abertos, sem formulário nenhum', async ({
    page,
  }) => {
    seed();
    await open(page);

    await expect(page.locator('.person .name')).toHaveText([
      'Bruno',
      'Raphael',
      'Carla',
      'Alice',
      'Dani',
    ]);
    // O resumo de uma linha do que cada um pode fazer (a pessoa revogada não tem).
    await expect(page.locator('.person .abilities')).toHaveText([
      TV_SUMMARY,
      'Usar o Treino',
      TV_SUMMARY,
      'Usar o Treino',
    ]);
    await expect(page.locator('.revoked')).toHaveText('Acesso removido');
    await expect(page.getByRole('button', { name: /^Permissões de Carla/ })).toHaveCount(0);
    await expect(page.getByRole('heading', { level: 2, name: 'Convites Pendentes' })).toBeVisible();
    await expect(page.locator('app-guests-section form')).toHaveCount(0);
    await expectNoHorizontalScroll(page);
  });

  test('pausar é um toque, sem confirmação, e retomar desfaz; revogada não tem pausa', async ({
    page,
  }, info) => {
    seed();
    await open(page);
    const bruno = page.locator('.person', { hasText: 'Bruno' });

    await page.getByRole('button', { name: 'Pausar o acesso de Bruno' }).click();
    await expect(bruno.locator('.paused')).toHaveText('Pausado');
    await expect(page.getByText('Acesso pausado.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Pausar o acesso de Bruno' })).toHaveCount(0);
    expect(mock.guests.find((g) => g.id === BRUNO.id)?.pausedAt).toBeTruthy();
    // A pausa não revoga: as permissões seguem aparecendo, e a pessoa revogada não ganha botão de pausa.
    await expect(bruno.locator('.abilities')).toHaveText(TV_SUMMARY);
    await expect(page.getByRole('button', { name: 'Pausar o acesso de Carla' })).toHaveCount(0);
    await expectNoHorizontalScroll(page);
    await screenshot(page, `test-results/pessoas-pausado-${info.project.name}.png`);

    await page.getByRole('button', { name: 'Retomar o acesso de Bruno' }).click();
    await expect(bruno.locator('.paused')).toHaveCount(0);
    await expect(page.getByText('Acesso retomado.')).toBeVisible();
    expect(mock.guests.find((g) => g.id === BRUNO.id)?.pausedAt ?? null).toBeNull();
  });

  test('sem ninguém, uma linha só e nenhum título de convites', async ({ page }) => {
    await open(page);
    await expect(page.locator('.empty')).toHaveCount(1);
    await expect(page.getByText('Ninguém foi convidado ainda.')).toBeVisible();
    await expect(page.getByRole('heading', { level: 3 })).toHaveCount(0);
  });

  test('só com convites abertos, nada de bloco vazio para os convidados', async ({ page }) => {
    mock.seedInvite('Alice');
    await open(page);
    await expect(page.locator('.person .name')).toHaveText(['Alice']);
    await expect(page.locator('.empty')).toHaveCount(0);
  });
});

test.describe('Pessoas: convidar', () => {
  test('o botão abre "Convidar" da Família', async ({ page, context }) => {
    await mockFamilyApi(context, mock);
    seed();
    await open(page);
    await page.getByRole('link', { name: 'Convidar Alguém' }).click();
    await expect(page).toHaveURL(/\/familia\/convidar$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Convidar' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Criar Link' })).toBeVisible();
  });

  test('um convite ainda aberto diz o que dá e pode ser cancelado', async ({ page }, info) => {
    mock.guests.push({ ...BRUNO });
    const { token } = mock.seedInvite('Alice');
    await open(page);
    const alice = page.locator('.person', { hasText: 'Alice' });
    await expect(alice.locator('.abilities')).toHaveText(TV_SUMMARY);
    expect(await page.content()).not.toContain(token);
    const { width } = page.viewportSize()!;
    for (const [size, scheme] of [
      [360, 'light'],
      [360, 'dark'],
      [1280, 'light'],
      [1280, 'dark'],
    ] as const) {
      await page.setViewportSize({ width: size, height: 900 });
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
      await settle(page);
      await expectNoHorizontalScroll(page);
      expect(await smallTargets(page)).toEqual([]);
      await expectNoA11yViolations(page);
      await screenshot(page, `test-results/people-${size}-${scheme}-${info.project.name}.png`);
    }
    await page.setViewportSize({ width, height: 900 });

    await page.getByRole('button', { name: 'Remover convite de Alice' }).click();
    await alice.getByRole('button', { name: 'Remover Convite', exact: true }).click();
    await expect(page.getByText('Convite removido.')).toBeVisible();
    await expect(alice).toHaveCount(0);
    expect(mock.invites[0].status).toBe('revoked');
  });
});

test.describe('Pessoas: mudar o que alguém pode fazer', () => {
  const sheetOf = (page: Page, name: string) =>
    page.getByRole('dialog', { name: `Permissões de ${name}` });
  const openSheet = async (page: Page, name: string) => {
    await page.getByRole('button', { name: `Permissões de ${name}` }).click();
    await expect(sheetOf(page, name)).toBeVisible();
    return sheetOf(page, name);
  };

  test('a folha abre marcada com o que a pessoa tem e só deixa salvar o que mudou', async ({
    page,
  }) => {
    seed();
    await open(page);
    const sheet = await openSheet(page, 'Raphael');

    await expect(sheet).toContainText('até 30 segundos');
    await expect(sheet.getByRole('switch', { name: 'Usar o Treino' })).toBeChecked();
    await expect(sheet.getByRole('switch', { name: 'Ver a TV' })).not.toBeChecked();
    await expect(sheet.getByRole('button', { name: 'Salvar' })).toBeDisabled();

    // Mexer e desfazer devolve ao "nada a salvar"; cancelar não chama a API.
    await sheet.getByRole('switch', { name: 'Ver a TV' }).check();
    await expect(sheet.getByRole('button', { name: 'Salvar' })).toBeEnabled();
    await sheet.getByRole('switch', { name: 'Ver a TV' }).uncheck();
    await expect(sheet.getByRole('button', { name: 'Salvar' })).toBeDisabled();
    await sheet.getByRole('button', { name: 'Cancelar' }).click();
    await expect(sheet).toHaveCount(0);
    expect(permissionPuts()).toHaveLength(0);
    await expect(page.getByRole('button', { name: 'Permissões de Raphael' })).toBeFocused();
  });

  test('salvar envia a lista completa, atualiza a linha na hora e volta o foco ao botão', async ({
    page,
  }) => {
    seed();
    await open(page);
    const sheet = await openSheet(page, 'Raphael');

    // Ligar uma ação da TV liga "Ver a TV" junto; o Treino que ele já tinha segue na lista.
    await sheet.getByRole('switch', { name: 'Desligar a TV' }).check();
    await expect(sheet.getByRole('switch', { name: 'Ver a TV' })).toBeChecked();
    await sheet.getByRole('button', { name: 'Salvar' }).click();

    await expect(sheet).toHaveCount(0);
    expect(permissionPuts()).toHaveLength(1);
    expect(permissionPuts()[0].path).toBe(`/guests/${RAPHAEL.id}/permissions`);
    expect(permissionPuts()[0].body).toEqual({
      permissions: ['module:tv', 'tv:power', 'module:training'],
    });
    expect(mock.guests.find((g) => g.id === RAPHAEL.id)?.permissions).toEqual([
      'module:tv',
      'tv:power',
      'module:training',
    ]);

    await expect(page.locator('.person', { hasText: 'Raphael' }).locator('.abilities')).toHaveText(
      'Desligar a TV · Usar o Treino',
    );
    await expect(page.getByText('Permissões de Raphael salvas.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Permissões de Raphael' })).toBeFocused();
    // A linha já mostra o que a API devolveu: nenhuma leitura extra da lista.
    expect(mock.requests.filter((r) => r.method === 'GET' && r.path === '/guests')).toHaveLength(1);
  });

  test('trocar arquivos liga o controle do PC, vai na lista salva e aparece no resumo', async ({
    page,
  }) => {
    seed();
    await open(page);
    const sheet = await openSheet(page, 'Raphael');
    const control = sheet.getByRole('switch', { name: 'Controlar o PC' });
    const files = sheet.getByRole('switch', { name: 'Trocar arquivos com o PC' });
    await expect(files).not.toBeChecked();

    await files.check();
    await expect(control).toBeChecked();
    await expect(sheet.getByRole('switch', { name: 'Ver a tela do PC' })).not.toBeChecked();
    await control.uncheck();
    await expect(files).not.toBeChecked();
    await files.check();
    await expectNoHorizontalScroll(page);
    expect(await smallTargets(page)).toEqual([]);
    await expectNoA11yViolations(page);
    await sheet.getByRole('button', { name: 'Salvar' }).click();

    await expect(sheet).toHaveCount(0);
    expect(permissionPuts()[0].body).toEqual({
      permissions: ['module:training', 'module:pc', 'pc:files'],
    });
    await expect(page.locator('.person', { hasText: 'Raphael' }).locator('.abilities')).toHaveText(
      'Usar o Treino · Controlar o PC · Trocar arquivos com o PC',
    );
  });

  /** O aparelho da pessoa, com a sessão dela já aberta e a mesma conta que o administrador edita. */
  const deviceOf = async (context: BrowserContext, name: string) => {
    const identity = await mockIdentityApi(context);
    identity.guests.push(mock.guests.find((guest) => guest.displayName === name)!);
    identity.role = 'guest';
    identity.loggedIn = true;
    await mockTvApi(context, identity);
    const climate = await mockClimateApi(context);
    climate.connection = 'none';
    const page = await context.newPage();
    await installFakeEventSource(page);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const card = (id: string) => page.locator(`article[data-module="${id}"]`);
    const signIns = () =>
      identity.requests.filter(({ method, path }) => method === 'POST' && path === '/auth/login');
    return { page, climate, card, signIns };
  };

  test('ligar o Ar faz o cartão aparecer para a pessoa ao recarregar, sem entrar de novo', async ({
    page,
    browser,
  }) => {
    seed();
    const context = await browser.newContext({ serviceWorkers: 'block' });
    const guest = await deviceOf(context, 'Raphael');
    // Sem o interruptor não há cartão nem rota, e o app nem pergunta pelo Ar.
    await guest.page.goto('/ar');
    await expect(guest.page).toHaveURL(/\/$/);
    await expect(guest.card('training')).toBeVisible();
    await expect(guest.card('climate')).toHaveCount(0);
    expect(guest.climate.requests).toEqual([]);

    await open(page);
    const sheet = await openSheet(page, 'Raphael');
    await expect(sheet.getByRole('switch', { name: 'Usar o Aspirador' })).not.toBeChecked();
    await sheet.getByRole('switch', { name: 'Usar o Ar' }).check();
    await sheet.getByRole('button', { name: 'Salvar' }).click();
    await expect(sheet).toHaveCount(0);
    expect(permissionPuts()[0].body).toEqual({
      permissions: ['module:training', 'module:climate'],
    });
    await expect(page.locator('.person', { hasText: 'Raphael' }).locator('.abilities')).toHaveText(
      'Usar o Treino · Usar o Ar',
    );

    await guest.page.reload();
    await expect(guest.card('climate')).toBeVisible();
    // Only the card in front can be opened: its icon in the bar brings it there.
    await bringModule(guest.page, 'climate');
    await guest.page.getByRole('link', { name: 'Abrir Ar', exact: true }).click();
    await expect(guest.page).toHaveURL(/\/ar$/);
    expect(guest.signIns()).toEqual([]);
    await context.close();
  });

  test('ligar o Aspirador mostra o cartão no celular com um robô, e só nele', async ({
    page,
    browser,
  }) => {
    seed();
    const phone = await browser.newContext({ serviceWorkers: 'block' });
    await installFakeVacuum(phone, { units: [ROOM] });
    const site = await browser.newContext({ serviceWorkers: 'block' });
    const inApp = await deviceOf(phone, 'Raphael');
    const inBrowser = await deviceOf(site, 'Raphael');
    await inApp.page.goto('/aspirador');
    await expect(inApp.page).toHaveURL(/\/$/);
    await expect(inApp.card('training')).toBeVisible();
    await expect(inApp.card('vacuum')).toHaveCount(0);

    await open(page);
    const sheet = await openSheet(page, 'Raphael');
    await sheet.getByRole('switch', { name: 'Usar o Aspirador' }).check();
    await sheet.getByRole('button', { name: 'Salvar' }).click();
    await expect(sheet).toHaveCount(0);

    await inApp.page.reload();
    await expect(inApp.card('vacuum')).toBeVisible();
    await inBrowser.page.goto('/');
    await expect(inBrowser.card('training')).toBeVisible();
    await expect(inBrowser.card('vacuum')).toHaveCount(0);
    expect(inApp.signIns()).toEqual([]);
    await phone.close();
    await site.close();
  });

  test('o Ar e o Aspirador vêm logo depois da TV, legíveis no claro e no escuro', async ({
    page,
  }, info) => {
    seed();
    await open(page);
    const sheet = await openSheet(page, 'Bruno');
    await expect(sheet.locator('legend')).toHaveText([
      'Modelos Prontos',
      'TV',
      'Ar',
      'Aspirador',
      'Treino',
      'Compras',
      'PC',
    ]);
    await sheet.getByRole('switch', { name: 'Usar o Ar' }).check();
    for (const scheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
      await sheet.getByRole('switch', { name: 'Usar o Aspirador' }).scrollIntoViewIfNeeded();
      await settle(page);
      await expectNoHorizontalScroll(page);
      expect(await smallTargets(page)).toEqual([]);
      await expectNoA11yViolations(page);
      await screenshot(page, `test-results/people-sheet-${scheme}-${info.project.name}.png`);
    }
  });

  test('pessoa sem nenhum módulo não pode ser salva, e a folha diz por quê', async ({ page }) => {
    seed();
    await open(page);
    const sheet = await openSheet(page, 'Raphael');
    await sheet.getByRole('switch', { name: 'Usar o Treino' }).uncheck();
    await expect(sheet.getByRole('button', { name: 'Salvar' })).toBeDisabled();
    await expect(sheet.getByText('Ligue ao menos um módulo', { exact: false })).toBeVisible();
    expect(permissionPuts()).toHaveLength(0);
  });

  test('sem a confirmação recente a passkey é pedida; cancelar mantém tudo como estava', async ({
    page,
  }) => {
    seed();
    mock.stepUpValid = false;
    await open(page);
    const sheet = await openSheet(page, 'Raphael');
    await sheet.getByRole('switch', { name: 'Ver a TV' }).check();
    await sheet.getByRole('button', { name: 'Salvar' }).click();

    const confirm = page.getByRole('dialog', { name: 'Confirmar a mudança de permissões' });
    await expect(confirm).toBeVisible();
    await expect(confirm).toContainText('mudar as permissões de uma pessoa');
    await confirm.getByRole('button', { name: 'Cancelar' }).click();
    await expect(confirm).toHaveCount(0);

    await expect(sheet.getByRole('alert')).toContainText('não foi confirmada com a passkey');
    await expect(sheet.getByRole('alert')).toContainText('Nada foi alterado');
    await expect(sheet).toBeVisible();
    expect(mock.guests.find((g) => g.id === RAPHAEL.id)?.permissions).toEqual(['module:training']);
    // Só a primeira tentativa foi ao servidor: o pedido não é repetido sem a confirmação.
    expect(permissionPuts()).toHaveLength(1);
  });

  const ERRORS = [
    {
      name: '400: a combinação não foi aceita',
      arrange: (page: Page) =>
        failWith(page, `/guests/${RAPHAEL.id}/permissions`, 400, 'validation-failed'),
      text: 'combinação de permissões não foi aceita',
    },
    {
      name: '403 que não é de passkey: só administrador muda',
      arrange: (page: Page) =>
        failWith(page, `/guests/${RAPHAEL.id}/permissions`, 403, 'forbidden'),
      text: 'Só um administrador',
    },
    {
      name: '429: muitas tentativas',
      arrange: (page: Page) =>
        failWith(page, `/guests/${RAPHAEL.id}/permissions`, 429, 'rate-limited', {
          'retry-after': '9',
        }),
      text: 'Tente de novo em 9 s',
    },
    {
      name: 'sem rede',
      arrange: (page: Page) => dropConnection(page, `/guests/${RAPHAEL.id}/permissions`),
      text: 'Sem conexão',
    },
  ] as const;

  for (const scenario of ERRORS) {
    test(`erro ${scenario.name}`, async ({ page }) => {
      seed();
      await open(page);
      const sheet = await openSheet(page, 'Raphael');
      await scenario.arrange(page);
      await sheet.getByRole('switch', { name: 'Ver a TV' }).check();
      await sheet.getByRole('button', { name: 'Salvar' }).click();

      await expect(sheet.getByRole('alert')).toContainText(scenario.text);
      // A pessoa pode tentar de novo: a folha segue aberta e o botão, ativo.
      await expect(sheet.getByRole('button', { name: 'Salvar' })).toBeEnabled();
      expect(mock.guests.find((g) => g.id === RAPHAEL.id)?.permissions).toEqual([
        'module:training',
      ]);
    });
  }

  test('pessoa já revogada em outro lugar: a folha explica, não deixa salvar e a lista se atualiza', async ({
    page,
  }) => {
    seed();
    await open(page);
    const sheet = await openSheet(page, 'Raphael');
    // Outra aba revogou a pessoa enquanto esta folha estava aberta.
    mock.guests.find((g) => g.id === RAPHAEL.id)!.disabledAt = '2026-10-21T09:00:00Z';
    await sheet.getByRole('switch', { name: 'Ver a TV' }).check();
    await sheet.getByRole('button', { name: 'Salvar' }).click();

    await expect(sheet.getByRole('alert')).toContainText('já foi removido');
    await expect(sheet.getByRole('button', { name: 'Salvar' })).toBeDisabled();
    await sheet.getByRole('button', { name: 'Fechar' }).click();
    await expect(sheet).toHaveCount(0);
    await expect(page.locator('.person', { hasText: 'Raphael' }).locator('.revoked')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Permissões de Raphael' })).toHaveCount(0);
  });

  test('pessoa que sumiu da lista: a folha explica e a lista se atualiza', async ({ page }) => {
    seed();
    await open(page);
    const sheet = await openSheet(page, 'Raphael');
    mock.guests.splice(
      mock.guests.findIndex((g) => g.id === RAPHAEL.id),
      1,
    );
    await sheet.getByRole('switch', { name: 'Ver a TV' }).check();
    await sheet.getByRole('button', { name: 'Salvar' }).click();

    await expect(sheet.getByRole('alert')).toContainText('não está mais na lista');
    await expect(sheet.getByRole('button', { name: 'Salvar' })).toBeDisabled();
    await sheet.getByRole('button', { name: 'Fechar' }).click();
    await expect(page.locator('.person .name')).not.toContainText(['Raphael']);
  });

  test('Esc fecha a folha sem salvar', async ({ page }) => {
    seed();
    await open(page);
    const sheet = await openSheet(page, 'Bruno');
    await sheet.getByRole('switch', { name: 'Editar e reordenar atalhos' }).check();
    await page.keyboard.press('Escape');
    await expect(sheet).toHaveCount(0);
    expect(permissionPuts()).toHaveLength(0);
  });
});

test.describe('Pessoas: quem não é administrador nunca vê a tela', () => {
  test('a convidada é levada à Início e o servidor recusa o que ela chamar à mão', async ({
    context,
    page,
  }) => {
    await mockTvApi(context, mock);
    await installFakeEventSource(page);
    mock.guests.push({
      id: '00000000-0000-4000-8000-000000000051',
      displayName: GUEST.displayName,
      email: GUEST.email,
      password: GUEST.password,
      createdAt: '2026-10-19T15:00:00Z',
      disabledAt: null,
    });
    mock.role = 'guest';
    await page.goto('/ajustes/pessoas');
    await expect(page).toHaveURL(/\/$/);
    await expect(page.locator('.shortcuts a[href="/ajustes/aparelhos"]')).toHaveCount(0);
    await expect(page.getByText('Permissões de', { exact: false })).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'Convidar Alguém' })).toHaveCount(0);
    // A tela dela nunca chamou a rota de administrador.
    expect(permissionPuts()).toHaveLength(0);

    const status = await page.evaluate(async (bearer) => {
      const response = await fetch('/api/v1/identity/guests/x/permissions', {
        method: 'PUT',
        headers: {
          Authorization: 'Bearer ' + bearer,
          'Content-Type': 'application/json',
          // A rota exige a chave (a recusa por permissão é a que vale aqui, como na API real).
          'Idempotency-Key': crypto.randomUUID(),
        },
        body: JSON.stringify({ permissions: ['module:tv', 'tv:edit-shortcuts'] }),
      });
      return response.status;
    }, mock.issuedTokens.at(-1)!);
    expect(status).toBe(403);
  });
});
