import { Locator, Page } from '@playwright/test';
import { seedSettings } from '../catalog/catalog-seed';
import { Stack, asGuest, bootStack, hold, open } from '../catalog/catalog-setup';
import { NEWER_SHA, storedAgent, storedUpdate } from '../devices/devices-mock';
import { expect, expectNoHorizontalScroll, test } from '../fixtures';
import { expectNoA11yViolations, settle, smallTargets } from '../screens/screen-helpers';
import { ADDED, CONTROLS } from './inside-tabs-controls';
import { mockPeopleApi } from './people-mock';

// Playwright does not intercept what goes through the service worker. The dates depend on the time zone and language.
test.use({
  serviceWorkers: 'block',
  timezoneId: 'America/Sao_Paulo',
  locale: 'pt-BR',
  viewport: { width: 360, height: 740 },
});

let stack: Stack;
/** The authenticator of the account; the shared simulator does not know this address. */
let totp: { active: boolean; available: boolean; recoveryCodesRemaining: number };

test.beforeEach(async ({ context, page }) => {
  stack = await bootStack(context, page);
  seedSettings(stack);
  stack.identity.sessions.push({
    id: '00000000-0000-4000-8000-000000000002',
    userAgent: 'Mozilla/5.0 (Windows) Chrome/120',
    ip: '198.51.100.0/24',
    createdAt: '2026-10-24T10:00:00Z',
    lastUsedAt: '2026-10-25T10:00:00Z',
    isCurrent: false,
  });
  totp = { active: false, available: true, recoveryCodesRemaining: 0 };
  await context.route('**/api/v1/identity/me/totp', (route) => route.fulfill({ json: totp }));
  await mockPeopleApi(context, stack.identity);
  // The simulator of the computers covers this address of the one of the system.
  await context.route('**/api/v1/devices/agents/diagnostics**', (route) =>
    route.fulfill({ json: { items: [], retentionDays: 7 } }),
  );
});

const still = (page: Page) => page.emulateMedia({ reducedMotion: 'reduce' });
const button = (page: Page, name: string | RegExp) =>
  page.locator('main').getByRole('button', { name, exact: typeof name === 'string' });
const fold = (page: Page, name: string | RegExp) =>
  page.locator('main details').filter({ has: page.locator('summary', { hasText: name }) });

/** Opens every fold, also the ones that come from the data read by another fold. */
async function unfold(page: Page) {
  await expect(async () => {
    await page.locator('main details').evaluateAll((all) => {
      for (const details of all as HTMLDetailsElement[]) details.open = true;
    });
    await settle(page);
    await expect(page.locator('main details:not([open])')).toHaveCount(0, { timeout: 300 });
    await expect(page.locator('main app-loading-frame')).toHaveCount(0, { timeout: 2000 });
  }).toPass();
}

const ROLES = 'button|link|textbox|switch|checkbox|radio|spinbutton|searchbox|combobox';

/** What can be tapped or typed on the screen with the folds open, as `role "name"`, and the line of each fold. */
async function controls(page: Page): Promise<string[]> {
  await unfold(page);
  const tree = await page.locator('main').ariaSnapshot();
  const found = [
    ...tree.matchAll(new RegExp(`^\\s*- '?((?:${ROLES})(?: "(?:[^"\\\\]|\\\\.)*")?)`, 'gm')),
  ];
  const folds = await page
    .locator('main summary')
    .evaluateAll((all) =>
      all.map((line) => `fold "${line.textContent!.replace(/\s+/g, ' ').trim()}"`),
    );
  return [...found.map((match) => match[1]!), ...folds].sort();
}

interface Screen {
  readonly name: string;
  readonly path: string;
  readonly guest?: readonly string[];
  readonly reach?: (page: Page) => Promise<void>;
  readonly seed?: () => unknown;
}

const SCREENS: readonly Screen[] = [
  { name: 'Perfil', path: '/ajustes/perfil' },
  { name: 'Perfil of a guest', path: '/ajustes/perfil', guest: ['module:tv', 'tv:control'] },
  { name: 'Segurança', path: '/ajustes/seguranca' },
  {
    name: 'Segurança, every form open',
    path: '/ajustes/seguranca',
    seed: () => Object.assign(totp, { active: true, recoveryCodesRemaining: 2 }),
    reach: async (page) => {
      await unfold(page);
      await button(page, 'Encerrar os Outros').click();
      await button(page, 'Renomear Notebook').click();
      await button(page, 'Remover Celular').click();
      await button(page, 'Cadastrar Passkey').click();
    },
  },
  { name: 'Segurança of a guest', path: '/ajustes/seguranca', guest: ['module:tv'] },
  { name: 'Atalhos da Siri', path: '/ajustes/seguranca/siri' },
  {
    name: 'Atalhos da Siri, a new key',
    path: '/ajustes/seguranca/siri',
    reach: (page) => button(page, 'Criar Chave').click(),
  },
  { name: 'Sistema', path: '/ajustes/sistema' },
  { name: 'Tours', path: '/ajustes/tours' },
  { name: 'Sobre', path: '/ajustes/sobre' },
  { name: 'Dispositivos', path: '/ajustes/dispositivos', seed: () => seedEveryComputer() },
  { name: 'Dispositivos of a guest', path: '/ajustes/dispositivos', guest: ['module:pc'] },
];

/** A computer of the account, one that can go back a version, one removed, and a warning of each kind. */
function seedEveryComputer() {
  const { agents, alerts } = stack.devices;
  Object.assign(agents[0]!, { own: true, canRollback: true });
  agents.push(
    storedAgent({
      id: '00000000-0000-4000-8000-000000000003',
      slug: 'agent:antigo',
      name: 'PC antigo',
      revoked: true,
      connected: false,
    }),
  );
  alerts.push({
    id: 'alert-1',
    agentId: agents[1]!.id,
    agentName: 'Notebook',
    detectedAt: '2026-10-30T20:10:00Z',
    lastSeenAt: '2026-10-30T20:00:00Z',
    recoveredAt: null,
  });
}

async function visit(page: Page, screen: Screen) {
  screen.seed?.();
  if (screen.guest) asGuest(stack.identity, screen.guest);
  await open(page, screen.path);
  await screen.reach?.(page);
}

test.describe('every control of before is still there', () => {
  for (const screen of SCREENS) {
    test(screen.name, async ({ page }) => {
      await still(page);
      await visit(page, screen);
      const found = await controls(page);
      if (process.env['PRINT_CONTROLS']) console.log(`@@${JSON.stringify([screen.name, found])}`);
      else expect(found).toEqual([...CONTROLS[screen.name]!, ...(ADDED[screen.name] ?? [])].sort());
    });
  }
});

/** The names of the sections, from the top of the screen. */
const titles = (page: Page) =>
  page
    .locator('main :is(h2, .title-row)')
    .evaluateAll((all) =>
      all
        .filter((title) => title.getClientRects().length > 0)
        .map((title) => title.textContent!.replace(/\s+/g, ' ').trim()),
    );

test.describe('what people change most comes first, and the dangerous comes last', () => {
  test.beforeEach(({ page }) => still(page));

  test('Perfil', async ({ page }) => {
    await open(page, '/ajustes/perfil');
    expect(await titles(page)).toEqual([
      'Seu Nome',
      'Seu Tempo de Uso',
      'O que você pode fazer',
      'Conta',
      'Acesso',
    ]);
  });

  test('Segurança, with the recovery code next to the password', async ({ page }) => {
    await open(page, '/ajustes/seguranca');
    expect(await titles(page)).toEqual([
      'Aparelhos com Acesso',
      'Senha',
      'Passkeys',
      'Aplicativo Autenticador',
    ]);
    const box = async (locator: Locator) => (await locator.boundingBox())!;
    const password = await box(page.locator('app-password-section'));
    const code = await box(page.locator('#recovery-code-title'));
    const next = await box(page.locator('#security-title'));
    expect(code.y - password.y - password.height).toBeLessThan(next.y - code.y - code.height);
    const siri = await box(page.locator('main').getByRole('link', { name: /^Atalhos da Siri/ }));
    expect(siri.y).toBeGreaterThan((await box(page.locator('app-totp-section'))).y);
  });

  test('Sistema, with the errors next to the health', async ({ page }) => {
    await open(page, '/ajustes/sistema');
    expect(await titles(page)).toEqual([
      'TVs',
      'Saúde',
      'Erros dos Computadores',
      'Por Que as Sessões Acabam',
      'Capacidade',
      'Configuração',
    ]);
    await expect(page.locator('main summary h3')).toHaveText([
      'Dispositivos',
      'Início',
      'Limpeza',
      'Alimentos',
    ]);
  });

  test('one main action at most on each screen', async ({ page }) => {
    test.slow();
    for (const path of ['perfil', 'seguranca', 'seguranca/siri', 'sistema', 'sobre', 'tours']) {
      await open(page, `/ajustes/${path}`);
      expect(await page.locator('main .ui-btn.primary:visible').count(), path).toBeLessThanOrEqual(
        1,
      );
    }
    await open(page, '/ajustes/dispositivos');
    await expect(page.locator('main .ui-btn.primary:visible')).toHaveCount(1);
  });
});

test('a title stands alone: no line under it only repeats it', async ({ page }) => {
  test.slow();
  await still(page);
  await open(page, '/ajustes/seguranca/siri');
  await expect(page.getByText('sem abrir o app')).toHaveCount(0);
  await open(page, '/ajustes/sistema');
  await expect(page.getByText('Quantos PCs cada pessoa convidada pode conectar.')).toHaveCount(0);
  await expect(page.getByText('Desde o último início')).toHaveCount(0);
  // Right after a title comes what it names, never a sentence about it.
  for (const path of ['perfil', 'seguranca', 'seguranca/siri', 'sobre', 'dispositivos']) {
    await open(page, `/ajustes/${path}`);
    const sentences = await page.locator('main h2').evaluateAll((all) =>
      all
        .map((title) => title.nextElementSibling)
        .filter((next) => next?.matches('p.hint, .intro, :has(> .hint:first-child)'))
        .map((next) => next!.textContent!.trim()),
    );
    expect(sentences, path).toEqual([]);
  }
});

const OPTIONS: readonly (readonly [string, string, boolean])[] = [
  ['perfil', 'name-title', false],
  ['perfil', 'abilities-title', false],
  ['perfil', 'usage-title', true],
  ['perfil', 'session-title', false],
  ['seguranca', 'password-title', true],
  ['seguranca', 'recovery-code-title', true],
  ['seguranca', 'totp-title', false],
  ['seguranca', 'sessions-title', false],
  ['seguranca', 'security-title', false],
  ['sistema', 'system-tv-title', false],
  ['sistema', 'health-title', false],
  ['sistema', 'agent-errors-title', false],
  ['sistema', 'capacity-title', false],
  ['sistema', 'system-devices-title', true],
  ['sistema', 'system-home-title', true],
  ['sistema', 'system-cleanup-title', true],
  ['sistema', 'system-contact-title', true],
];

test.describe('each option of the search opens its screen at the option', () => {
  for (const [path, id, folded] of OPTIONS) {
    test(`${path}#${id}`, async ({ page }) => {
      await page.goto(`/ajustes/${path}#${id}`);
      const option = page.locator(`#${id}`);
      await expect(option).toBeFocused();
      await settle(page);
      await expect(option).toBeInViewport();
      if (!folded) return;
      const around = page.locator(
        `details:has(#${id}), details#${id}, #${id} + details, section:has(> #${id}) > details`,
      );
      await expect(around.first()).toHaveAttribute('open', '');
    });
  }
});

test.describe('Dispositivos', () => {
  const card = (page: Page, name: string) =>
    page.locator('.item').filter({ has: page.locator('.name', { hasText: name }) });

  test('a computer shows name, state and TV; versions are inside Mais Ações', async ({ page }) => {
    await still(page);
    await open(page, '/ajustes/dispositivos');
    const pc = card(page, 'PC de casa');
    await expect(pc.locator('.connection')).toHaveText('Conectado agora');
    await expect(pc.locator('.tv')).toHaveText('Android TV · 192.168.0.20');
    const details = [/^Sistema: Windows 11/, 'Versão 0.1.0', /^Adicionado em/, /^Instalada em/];
    for (const text of details) await expect(pc.getByText(text)).toBeHidden();
    await expect(pc.getByText('Atualizado', { exact: true })).toBeHidden();
    await pc.locator('summary').click();
    for (const text of details) await expect(pc.getByText(text)).toBeVisible();
  });

  test('a removed computer keeps its dates in a fold, without actions', async ({ page }) => {
    seedEveryComputer();
    await still(page);
    await open(page, '/ajustes/dispositivos');
    const gone = card(page, 'PC antigo');
    await expect(gone.getByText('Sem acesso')).toBeVisible();
    await expect(gone.getByText(/^Adicionado em/)).toBeHidden();
    await gone.locator('summary').click();
    await expect(gone.getByText(/^Adicionado em/)).toBeVisible();
    await expect(gone.getByRole('button')).toHaveCount(0);
  });

  test('a warning of a computer stays visible with the fold closed', async ({ page }) => {
    await still(page);
    const { agents, beacons } = stack.devices;
    agents.length = 0;
    const warned = (name: string, update: Parameters<typeof storedUpdate>[0] | null, n: number) =>
      storedAgent({
        id: `00000000-0000-4000-8000-00000000000${n}`,
        slug: `agent:${n}`,
        name,
        update: update && storedUpdate(update),
      });
    agents.push(
      warned('PC falho', { state: 'failed', reason: 'pacote incompleto' }, 1),
      warned('PC bloqueado', { state: 'blocked', blockedSha: NEWER_SHA }, 2),
      warned('PC sem aviso de versão', null, 3),
      warned('PC pendente', { state: 'pending', latestSha: NEWER_SHA }, 4),
      { ...warned('PC parado', {}, 5), connected: false, lastSeenAt: '2026-10-18T15:30:00Z' },
    );
    beacons.push({
      agentId: agents[4]!.id,
      stage: 'child_spawn',
      code: 'blocked_sac',
      detail: null,
      at: '2026-10-20T09:00:00Z',
      firstFailAt: null,
      count: 1,
      verified: false,
      version: null,
      os: null,
      rejectReason: null,
      rejectedAt: null,
    });
    await open(page, '/ajustes/dispositivos');
    await expect(page.locator('main details[open]')).toHaveCount(0);
    for (const [name, text] of [
      ['PC falho', 'Falha de Atualização'],
      ['PC bloqueado', 'Versão nova bloqueada: ela caiu repetidamente'],
      ['PC sem aviso de versão', 'Versão desconhecida: atualize o programa'],
      ['PC pendente', 'Atualização pronta'],
      ['PC parado', /Não conseguiu iniciar: o Windows bloqueou o programa/],
    ] as const) {
      await expect(card(page, name).getByText(text, { exact: true }).first(), name).toBeVisible();
    }
    // Only the computer with a ready update offers it outside the fold.
    const update = (name: string) =>
      card(page, name).getByRole('button', { name: /^Atualizar agora/ });
    await expect(update('PC pendente')).toBeVisible();
    await expect(card(page, 'PC pendente').getByText('Versão 0.1.0').first()).toBeVisible();
    await expect(update('PC falho')).toBeHidden();
    // The reason and the dates of the failure are in the fold.
    await expect(card(page, 'PC falho').getByText(/pacote incompleto/)).toBeHidden();
    await card(page, 'PC falho').locator('summary').click();
    await expect(card(page, 'PC falho').getByText(/pacote incompleto/)).toBeVisible();
  });
});

test('what erases data still says what is deleted', async ({ page }) => {
  test.slow();
  await still(page);
  await open(page, '/ajustes/perfil');
  await expect(
    page.getByText('Fotos de progresso, avaliações físicas e vídeos salvos existem só aqui.'),
  ).toBeVisible();
  Object.assign(totp, { active: true, recoveryCodesRemaining: 8 });
  await open(page, '/ajustes/seguranca');
  await expect(page.getByText(/Guarde os códigos de recuperação em lugar seguro/)).toBeVisible();
  await expect(page.getByText(/A passkey só confirma ações importantes/)).toBeVisible();
  await fold(page, 'Esqueci a senha').locator('summary').click();
  await expect(page.getByText(/Todas as sessões serão encerradas/)).toBeVisible();
  for (const [action, effect] of [
    ['Trocar de Celular', /os códigos de recuperação de hoje param de valer/],
    ['Gerar Novos Códigos', /Os códigos de recuperação de hoje param de valer na hora/],
    ['Desativar', /os códigos de recuperação param de\s+valer/],
  ] as const) {
    await button(page, action).click();
    await expect(page.getByText(effect)).toBeVisible();
    await button(page, 'Cancelar').click();
  }
  await open(page, '/ajustes/seguranca/siri');
  await button(page, 'Remover iPhone do dono').click();
  await expect(page.getByText(/Os atalhos que usam esta chave param de funcionar/)).toBeVisible();
});

test('the rules of the password are visible when typing', async ({ page }) => {
  await still(page);
  await open(page, '/ajustes/seguranca');
  await fold(page, 'Trocar a Senha').locator('summary').click();
  await page.locator('#new-password').pressSequentially('curta');
  await expect(page.getByText('Pelo menos 10 caracteres.')).toBeInViewport();
  await expect(
    page.getByText(/os outros acessos serão encerrados em até 10 minutos/),
  ).toBeVisible();
});

/** The screens that have folds, and one fold of each. */
const FOLDS = [
  ['perfil', /Limites, Uso/],
  ['seguranca', 'Trocar a Senha'],
  ['seguranca', 'Esqueci a senha'],
  ['seguranca', 'Este aparelho'],
  ['sistema', 'Limpeza'],
  ['dispositivos', 'Mais Ações'],
] as const;

/** The heights a fold goes through from the action until it stops. */
async function heights(details: Locator, act: () => Promise<void>): Promise<number[]> {
  await details.evaluate((element) => {
    const seen: number[] = [];
    (window as unknown as { __heights: number[] }).__heights = seen;
    const read = () => {
      seen.push(Math.round(element.getBoundingClientRect().height));
      if (seen.length < 60) requestAnimationFrame(read);
    };
    read();
  });
  await act();
  await expect
    .poll(() =>
      details.evaluate(() => (window as unknown as { __heights: number[] }).__heights.length),
    )
    .toBe(60);
  return details.evaluate(() => (window as unknown as { __heights: number[] }).__heights);
}

test.describe('the folds', () => {
  for (const [path, name] of FOLDS) {
    test(`a fold opens and closes by touch and by keyboard: ${path}, ${name}`, async ({ page }) => {
      await open(page, `/ajustes/${path}`);
      const details = fold(page, name).first();
      const line = details.locator('> summary');
      await line.tap();
      await expect(details).toHaveAttribute('open', '');
      await expect(details.locator('> :not(summary)').first()).toBeVisible();
      await line.tap();
      await expect(details).not.toHaveAttribute('open', '');
      await expect(details.locator('> :not(summary)').first()).toBeHidden();
      await line.focus();
      await page.keyboard.press('Enter');
      await expect(details).toHaveAttribute('open', '');
      await page.keyboard.press('Space');
      await expect(details).not.toHaveAttribute('open', '');
    });

    test(`and a fold tapped twice fast ends closed: ${path}, ${name}`, async ({ page }) => {
      await open(page, `/ajustes/${path}`);
      const details = fold(page, name).first();
      const closed = (await details.boundingBox())!.height;
      // Several pairs: the second tap may come before or after the page hears of the first.
      for (let pair = 0; pair < 4; pair++) await details.locator('> summary').dblclick();
      await expect
        .poll(async () => Math.abs((await details.boundingBox())!.height - closed))
        .toBeLessThan(1);
      await expect(details).not.toHaveAttribute('open', '');
    });
  }

  test('a fold opens and closes in height, without a cut', async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium', 'the browser has to animate a height up to auto');
    await open(page, '/ajustes/sistema');
    const details = fold(page, 'Limpeza');
    for (const _way of ['opens', 'closes']) {
      const seen = await heights(details, () => details.locator('summary').click());
      const ends = [Math.min(...seen), Math.max(...seen)] as const;
      const between = new Set(
        seen.filter((height) => height > ends[0] + 1 && height < ends[1] - 1),
      );
      expect(between.size).toBeGreaterThan(2);
      // No step is a jump: half of the way at once is what the cut did.
      const steps = seen.slice(1).map((height, index) => Math.abs(height - seen[index]!));
      expect(Math.max(...steps)).toBeLessThan((ends[1] - ends[0]) * 0.75);
    }
  });

  test('an open fold does not cut the ring of the field in focus', async ({ page }) => {
    await open(page, '/ajustes/seguranca');
    const details = fold(page, 'Trocar a Senha');
    await details.locator('summary').click();
    await settle(page);
    expect(
      await details.evaluate((element) => getComputedStyle(element, '::details-content').overflow),
    ).toBe('visible');
  });
});

test('a row that leaves closes its place and the others slide', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'the browser has to animate a height from auto');
  asGuest(stack.identity, ['module:pc']);
  await open(page, '/ajustes/dispositivos');
  const second = page.locator('.item', { hasText: 'Notebook' });
  await button(page, 'Tirar o acesso de PC de casa').click();
  const places = second.evaluate(async (element) => {
    const seen: number[] = [];
    for (let frame = 0; frame < 90; frame++) {
      await new Promise((resolve) => requestAnimationFrame(resolve));
      seen.push(Math.round(element.getBoundingClientRect().top + scrollY));
    }
    return seen;
  });
  await page.locator('.confirm').getByRole('button', { name: 'Tirar o Acesso' }).click();
  await expect(page.locator('.item')).toHaveCount(1);
  const seen = await places;
  const [from, to] = [Math.max(...seen), Math.min(...seen)];
  expect(from - to).toBeGreaterThan(100);
  const between = new Set(seen.filter((place) => place > to + 2 && place < from - 2));
  expect(between.size).toBeGreaterThan(2);
});

test('reduced motion: no animation runs', async ({ page }) => {
  test.slow();
  await still(page);
  await page.addInitScript(() => {
    const seen: string[] = [];
    (window as unknown as { __moved: string[] }).__moved = seen;
    const note = (event: Event) => {
      const { animationName, propertyName } = event as AnimationEvent & TransitionEvent;
      // The shape of a wait pulses on purpose, and a color is not a movement.
      if (animationName && !/ui-pulse|ui-wait-in/.test(animationName)) seen.push(animationName);
      if (propertyName && !/color|filter/.test(propertyName)) seen.push(propertyName);
    };
    document.addEventListener('animationstart', note, true);
    document.addEventListener('transitionrun', note, true);
  });
  for (const path of ['perfil', 'seguranca', 'seguranca/siri', 'sistema', 'dispositivos']) {
    await open(page, `/ajustes/${path}`);
    for (const line of await page.locator('main summary:visible').all()) {
      await line.click();
      await line.click();
    }
    expect(
      await page.evaluate(() => (window as unknown as { __moved: string[] }).__moved),
      path,
    ).toEqual([]);
  }
});

test('the drawing shown while the profile loads follows the order of the screen', async ({
  page,
}) => {
  await still(page);
  const release = await hold(page, '**/api/v1/identity/me');
  await page.goto('/ajustes/perfil');
  const drawing = page.locator('.bs-settings-profile-content:visible').first();
  await expect(drawing).toBeVisible();
  const middle = (selector: string) =>
    drawing
      .locator(selector)
      .first()
      .evaluate((bone) => bone.getBoundingClientRect().top);
  expect(await middle('.bs-input')).toBeLessThan(await middle('.bs-identity'));
  await expect(drawing.locator('> .bs-section-label')).toHaveCount(5);
  release();
  await expect(page.getByRole('heading', { level: 2, name: 'Seu Nome' })).toBeVisible();
});

const SIZES = [360, 412, 1280] as const;

for (const scheme of ['light', 'dark'] as const) {
  for (const width of SIZES) {
    test(`every screen fits ${width} px with targets of 44 px, in the ${scheme} theme`, async ({
      page,
    }) => {
      test.slow();
      await page.setViewportSize({ width, height: width === 1280 ? 900 : 780 });
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
      seedEveryComputer();
      for (const path of [
        'perfil',
        'seguranca',
        'seguranca/siri',
        'sistema',
        'dispositivos',
        'tours',
        'sobre',
      ]) {
        await open(page, `/ajustes/${path}`);
        await unfold(page);
        await expectNoHorizontalScroll(page);
        expect(await smallTargets(page), path).toEqual([]);
        await expectNoA11yViolations(page);
      }
    });
  }
}
