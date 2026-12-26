import { join } from 'node:path';
import { Locator, Page } from '@playwright/test';
import { GUEST, IdentityMock, OWNER, mockIdentityApi } from '../auth/identity-mock';
import { expect, expectNoHorizontalScroll, screenshot, test } from '../fixtures';
import { expectNoA11yViolations, settle, smallTargets } from '../screens/screen-helpers';
import { TvMock, emitSse, installFakeEventSource, mockTvApi, waitForTvStream } from './tv-mock';

// A API é simulada pelas rotas do Playwright, que não enxergam o que passa pelo service worker.
test.use({ serviceWorkers: 'block' });

/** Onde vão os prints (quem roda o teste aponta uma pasta); sem a variável, ficam em `test-results`. */
const SHOTS = process.env['TV_ADB_PERMISSION_SHOTS'] ?? 'test-results';

const UNAUTHORIZED = {
  status: 502,
  kind: 'command-failed',
  extra: { agentError: 'adb_unauthorized' },
} as const;

let identity: IdentityMock;
let tv: TvMock;

test.beforeEach(async ({ context, page }) => {
  identity = await mockIdentityApi(context);
  tv = await mockTvApi(context, identity);
  await installFakeEventSource(page);
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
});

/**
 * O que o agente conta: fica no estado que a API devolve (o app o confere depois de um pedido recusado) e, com `push`,
 * chega também pelo fluxo de eventos.
 */
async function saysAgent(
  page: Page,
  adbPermission: 'granted' | 'missing' | 'pending',
  reason: string | null = null,
  push = true,
): Promise<void> {
  tv.state = { ...tv.state, adbPermission, adbPermissionReason: reason };
  if (push) await emitSse(page, 'tv.state', tv.state);
}

async function openTv(page: Page, who: { email: string; password: string } = OWNER): Promise<void> {
  await page.goto('/entrar');
  await page.getByLabel('E-mail').fill(who.email);
  await page.getByLabel('Senha', { exact: true }).fill(who.password);
  await page.getByRole('button', { name: 'Entrar', exact: true }).click();
  await expect(page).toHaveURL(/\/$/);
  await page.goto('/tv');
  await waitForTvStream(page, tv);
  await emitSse(page, 'tv.state', tv.state);
  await emitSse(page, 'tv.shortcuts', tv.shortcuts);
}

const button = (root: Page | Locator, name: string) =>
  root.getByRole('button', { name, exact: true });
const sheet = (page: Page) => page.locator('app-tv-adb-permission .sheet');
const helpSheet = (page: Page) => page.getByRole('dialog', { name: 'Não Deu Certo' });
const notice = (page: Page) => page.locator('.tv-notice.shown');
const label = (page: Page) => notice(page).locator('.label');
/**
 * O aviso está na TV e o app já o viu (`pending`). O rótulo não serve de sinal: é o mesmo enquanto o pedido ainda está a
 * caminho, e o texto dessa fase termina com esta mesma frase. Por isso o texto inteiro do recado é que conta.
 */
const expectWaiting = (page: Page) =>
  expect(notice(page).locator('.ui-visually-hidden')).toHaveText(
    'Aceite na TV e marque Sempre permitir.',
  );
const shortcut = (page: Page, name: string) => page.getByRole('button', { name, exact: true });

test.describe('a TV ainda não liberou o ADB', () => {
  test('o atalho recusado mostra o aviso, o controle segue usável e "Agora não" não insiste', async ({
    page,
  }, info) => {
    await openTv(page);
    tv.commandFailure = UNAUTHORIZED;
    await shortcut(page, 'Atalho 1').click();

    await expect(notice(page)).toBeVisible();
    await expect(label(page)).toHaveText('Aceite na TV');
    // Em vez de só mostrar o erro: nenhuma mensagem de erro em cima do aviso.
    await expect(page.getByRole('alert')).toHaveCount(0);
    // Não é modal: o resto da tela não fica inerte e as teclas seguem saindo.
    tv.commandFailure = null;
    await button(page, 'OK').click();
    await expect.poll(() => tv.keysSent()).toContain('OK');
    // O aviso não cobre a seta de cima: o toque na seta cai no botão dela.
    const arrow = (await button(page, 'Para cima').locator('svg').boundingBox())!;
    const hit = await page.evaluate(
      ({ x, y }) => document.elementFromPoint(x, y)?.closest('button')?.getAttribute('aria-label'),
      { x: arrow.x + arrow.width / 2, y: arrow.y + arrow.height / 2 },
    );
    expect(hit).toBe('Para cima');
    await expect(button(page, 'Configurações da TV')).toBeEnabled();
    await settle(page);
    await expectNoHorizontalScroll(page);
    expect(await smallTargets(page)).toEqual([]);
    await expectNoA11yViolations(page);
    if (info.project.name === 'iphone-12') {
      await screenshot(page, join(SHOTS, 'tv-adb-permission-sheet-iphone-12-light.png'));
    }

    await button(notice(page), 'Agora não').click();
    await expect(notice(page)).toBeHidden();
    // Os atalhos mostram o sinal discreto, e uma nova recusa vira só o aviso curto (a folha não volta).
    await expect(shortcut(page, 'Atalho 1, precisa de permissão')).toBeVisible();
    tv.commandFailure = UNAUTHORIZED;
    await shortcut(page, 'Atalho 2, precisa de permissão').click();
    // Sem a folha da permissão, a folha de ajuda explica o que fazer e oferece "Tentar de Novo".
    const help = page.getByRole('dialog', { name: 'Não Deu Certo' });
    await expect(help.getByRole('alert')).toHaveText(
      'A TV ainda não liberou o app. Toque em Tentar de Novo e aceite na TV.',
    );
    await expect(notice(page)).toBeHidden();
    await help.getByRole('button', { name: 'Fechar' }).click();
  });

  test('sem permissão, o nome de um app sem ícone fica em contraste cheio e o desenho do sistema segue esmaecido', async ({
    page,
  }) => {
    const base = { tvLabel: null, enabled: true, installed: true };
    tv.shortcuts = [
      { ...base, package: 'exemplo.pacote.app1', customLabel: 'Horta' },
      { ...base, package: 'org.videolan.vlc', customLabel: 'Melodia' },
      { ...base, package: 'exemplo.tv.settings', customLabel: 'Ajustes' },
    ].map((s, index) => ({
      ...s,
      position: index + 1,
      id: `00000000-0000-4000-8000-00000000000${index + 1}`,
    }));
    await openTv(page);
    await saysAgent(page, 'missing', 'never');
    await expect(page.locator('.shortcut.needs-permission')).toHaveCount(3);

    // A opacidade que chega à tela é o produto da do elemento e de todos os que o contêm.
    const painted = (selector: string) =>
      page.locator(`.shortcut.needs-permission ${selector}`).evaluateAll((elements) =>
        elements.map((element) => {
          let opacity = 1;
          for (let node: Element | null = element; node; node = node.parentElement)
            opacity *= Number(getComputedStyle(node).opacity);
          return Math.round(opacity * 100) / 100;
        }),
      );
    await expect.poll(() => painted('.fallback.named .label')).toEqual([1, 1]);
    expect(await painted('.system-glyph')).toEqual([0.7]);
    await expectNoA11yViolations(page);
  });

  test('Pedir na TV deixa o recado fixo até o aceite, e depois prova a permissão uma vez', async ({
    page,
  }, info) => {
    await openTv(page);
    tv.commandFailure = UNAUTHORIZED;
    await shortcut(page, 'Atalho 1').click();
    await expect(notice(page)).toBeVisible();

    // O agente deixa o aviso na TV: o pedido volta recusado e o estado conta que está pendente.
    await saysAgent(page, 'pending', null, false);
    await button(notice(page), 'Pedir').click();
    await expect.poll(() => tv.count('/shortcuts/refresh')).toBe(1);
    await expect(label(page)).toHaveText('Marque Sempre permitir');
    await expectWaiting(page);
    // O recado não pega o toque: o controle por baixo continua usável enquanto se aceita na TV.
    tv.commandFailure = null;
    await button(page, 'OK').click();
    await expect.poll(() => tv.keysSent()).toContain('OK');
    await settle(page);
    await expectNoHorizontalScroll(page);
    if (info.project.name === 'iphone-12') {
      await screenshot(page, join(SHOTS, 'tv-adb-permission-notice-iphone-12-light.png'));
    }

    // A TV aceitou: o agente conta `granted`, e o app faz mais um pedido de lista (a prova). O "Pronto" só é falado.
    await saysAgent(page, 'granted');
    await expect(notice(page)).toBeHidden();
    await expect(page.getByRole('status').filter({ hasText: 'Pronto: a TV liberou' })).toHaveCount(
      1,
    );
    await expect.poll(() => tv.count('/shortcuts/refresh')).toBe(2);
    await expect(page.locator('.shortcut.needs-permission')).toHaveCount(0);
  });

  test('sem o "pending" do agente não há recado: a folha diz que a TV não mostrou o pedido', async ({
    page,
  }) => {
    await openTv(page);
    tv.commandFailure = UNAUTHORIZED;
    await shortcut(page, 'Atalho 1').click();
    // O pedido volta recusado, mas o agente conta que nada foi pedido à TV (por exemplo, outro aparelho no endereço).
    await saysAgent(page, 'missing', 'never', false);
    await button(notice(page), 'Pedir').click();
    await expect(sheet(page)).toContainText('A TV não mostrou o pedido', { timeout: 10_000 });
    await expect(sheet(page)).toContainText('ligue a Depuração USB');
    await expect(notice(page)).toHaveCount(0); // a instrução inteira ocupa o lugar da linha
    await settle(page);
    await expectNoHorizontalScroll(page);
    expect(await smallTargets(page)).toEqual([]);
    await expectNoA11yViolations(page);

    // "Tentar de Novo" faz um pedido novo, e desta vez o aviso aparece.
    await saysAgent(page, 'pending', null, false);
    await button(sheet(page), 'Tentar de Novo').click();
    await expect.poll(() => tv.count('/shortcuts/refresh')).toBe(2);
    await expect(label(page)).toHaveText('Marque Sempre permitir');
  });

  test('uma TV que guarda uma recusa antiga: a folha diz como apagá-la', async ({ page }, info) => {
    await openTv(page);
    tv.commandFailure = UNAUTHORIZED;
    await shortcut(page, 'Atalho 1').click();
    await saysAgent(page, 'missing', 'tv_refused', false);
    await button(notice(page), 'Pedir').click();
    await expect(sheet(page)).toContainText('Revogar autorizações de depuração USB', {
      timeout: 10_000,
    });
    if (info.project.name === 'iphone-12') {
      await settle(page);
      await screenshot(page, join(SHOTS, 'tv-adb-permission-refused-iphone-12-light.png'));
    }
    await button(sheet(page), 'Agora não').click();
    await expect(sheet(page)).toBeHidden();
  });

  test('um PC que não responde acaba o pedido com o motivo, e "Tentar" recomeça', async ({
    page,
    context,
  }) => {
    await openTv(page);
    tv.commandFailure = UNAUTHORIZED;
    await shortcut(page, 'Atalho 1').click();
    await expect(notice(page)).toBeVisible();
    // O pedido chega à API e nunca volta.
    let held = 0;
    await context.route('**/api/v1/tv/shortcuts/refresh*', () => void (held += 1));
    await page.clock.install();
    await button(notice(page), 'Pedir').click();
    await expect.poll(() => held).toBe(1);
    await expect(label(page)).toHaveText('Marque Sempre permitir');
    await page.clock.runFor(46_000);
    await expect(label(page)).toHaveText('PC sem Resposta');
    await expect(notice(page)).toContainText('O servidor ou o PC não respondeu');
    await button(notice(page), 'Tentar').click();
    await expect.poll(() => held).toBe(2);
    await expect(label(page)).toHaveText('Marque Sempre permitir');
  });

  test('se ninguém aceita na TV, a folha volta dizendo isso', async ({ page }) => {
    await openTv(page);
    tv.commandFailure = UNAUTHORIZED;
    await shortcut(page, 'Atalho 1').click();
    await saysAgent(page, 'pending', null, false);
    await button(notice(page), 'Pedir').click();
    await expect(label(page)).toHaveText('Marque Sempre permitir');
    await expectWaiting(page);
    await saysAgent(page, 'missing', 'prompt_expired');
    await expect(label(page)).toHaveText('Ninguém Aceitou');
    await expect(notice(page)).toContainText('Ninguém aceitou na TV');
    await expect(button(notice(page), 'Pedir')).toBeVisible();
  });

  test('só a TV que esqueceu a permissão abre a folha sozinha; uma nunca liberada não', async ({
    page,
  }) => {
    await openTv(page);
    await saysAgent(page, 'granted');
    await expect(notice(page)).toBeHidden();
    await saysAgent(page, 'missing', 'never');
    await expect(notice(page)).toBeHidden();
    await expect(shortcut(page, 'Atalho 1, precisa de permissão')).toBeVisible();
    await saysAgent(page, 'missing', 'tv_forgot');
    await expect(notice(page)).toBeVisible();
    // Só abrir a folha nunca pede nada à TV: o pedido é o toque em "Pedir na TV".
    expect(tv.count('/shortcuts/refresh')).toBe(0);
  });

  test('"Agora não" vale por TV neste aparelho, mesmo recarregando o app', async ({ page }) => {
    await openTv(page);
    await saysAgent(page, 'missing', 'tv_forgot');
    await button(notice(page), 'Agora não').click();
    await page.reload();
    await waitForTvStream(page, tv);
    await emitSse(page, 'tv.state', tv.state);
    await emitSse(page, 'tv.shortcuts', tv.shortcuts);
    await saysAgent(page, 'missing', 'tv_forgot');
    await expect(shortcut(page, 'Atalho 1, precisa de permissão')).toBeVisible();
    await expect(notice(page)).toBeHidden();
  });

  test('depois de "Agora não", "Tentar de Novo" pede a permissão à TV outra vez', async ({
    page,
  }) => {
    await openTv(page);
    tv.commandFailure = UNAUTHORIZED;
    // Primeiro toque no atalho: abre a folha de permissão
    await shortcut(page, 'Atalho 1').click();
    await expect(notice(page)).toBeVisible();
    await expect(label(page)).toHaveText('Aceite na TV');
    // "Agora não" fecha a folha e cala por 24h
    await button(notice(page), 'Agora não').click();
    await expect(notice(page)).toBeHidden();
    // Segundo toque no atalho: abre a folha de ajuda com "Tentar de Novo"
    await shortcut(page, 'Atalho 1, precisa de permissão').click();
    await expect(helpSheet(page)).toBeVisible();
    await expect(helpSheet(page)).toContainText('Tentar de Novo');
    await expect(helpSheet(page)).toContainText(
      'A TV ainda não liberou o app. Toque em Tentar de Novo e aceite na TV.',
    );
    // "Tentar de Novo" faz o pedido de lista barulhento (não quiet)
    await button(helpSheet(page), 'Tentar de Novo').click();
    await expect.poll(() => tv.count('/shortcuts/refresh')).toBe(1);
    // O agente diz "pending": aparece o recado do aceite, sem folha
    await saysAgent(page, 'pending');
    await expect(notice(page)).toContainText('Aceite na TV e marque Sempre permitir');
    await expect(helpSheet(page)).toBeHidden();
    // Aceito na TV: o mesmo toque ganha a prova (mais um pedido de lista), e os atalhos deixam de pedir permissão.
    tv.commandFailure = null;
    await saysAgent(page, 'granted');
    await expect.poll(() => tv.count('/shortcuts/refresh')).toBe(2);
    await expect(page.locator('.shortcut.needs-permission')).toHaveCount(0);
  });

  test('outro aparelho no endereço: "É a mesma TV" pede confirmação, refaz o registro e segue com o pedido de sempre', async ({
    page,
  }) => {
    await openTv(page);
    tv.commandFailure = {
      status: 502,
      kind: 'command-failed',
      extra: { agentError: 'adb_device_changed' },
    };
    await shortcut(page, 'Atalho 1').click();
    await expect(sheet(page)).toContainText('Outro aparelho respondeu no endereço da TV');
    await expect(notice(page)).toHaveCount(0); // a pergunta é uma folha própria, e nada mais aparece
    // Sem o pedido de permissão aqui (o agente se recusa a falar com esse aparelho): só a saída explícita.
    await expect(button(page, 'Pedir')).toHaveCount(0);

    await button(sheet(page), 'É a mesma TV').click();
    await expect(sheet(page)).toContainText('Esta é a mesma TV? (ex.: trocou de Wi-Fi para cabo)');
    await expect(sheet(page)).toContainText(
      'A TV vai pedir permissão; aceite marcando Sempre permitir.',
    );
    expect(tv.count('/adb/rebind')).toBe(0); // nada foi enviado antes de confirmar
    await button(sheet(page), 'Não').click();
    await expect(sheet(page)).toContainText('Outro aparelho respondeu no endereço da TV');
    expect(tv.count('/adb/rebind')).toBe(0);

    // Confirmado: o registro é refeito e, em seguida, vem o pedido de permissão de sempre.
    tv.commandFailure = null;
    await button(sheet(page), 'É a mesma TV').click();
    await button(sheet(page), 'Sim, é a mesma').click();
    await expect.poll(() => tv.count('/adb/rebind')).toBe(1);
    await expect.poll(() => tv.count('/shortcuts/refresh')).toBe(1);
    await expect(sheet(page)).toBeHidden();
  });

  test('uma conta convidada, mesmo com o controle de apps, vê "Peça ao dono da TV" e não o botão', async ({
    page,
  }) => {
    identity.guests.push({
      id: '00000000-0000-4000-8000-000000000071',
      displayName: 'Convidada',
      email: GUEST.email,
      password: GUEST.password,
      createdAt: '2026-10-19T15:00:00Z',
      disabledAt: null,
      permissions: ['module:tv', 'tv:control', 'tv:launch'],
    });
    await openTv(page, GUEST);
    tv.commandFailure = {
      status: 502,
      kind: 'command-failed',
      extra: { agentError: 'adb_device_changed' },
    };
    await shortcut(page, 'Atalho 1').click();
    await expect(notice(page)).toContainText('Peça ao dono da TV');
    await expect(button(notice(page), 'É a mesma TV')).toHaveCount(0);
    await expect(button(notice(page), 'Pedir')).toHaveCount(0);
    expect(tv.count('/adb/rebind')).toBe(0);
  });

  test('registro apagado por um pareamento novo com outro aparelho: recado calmo, sem folha', async ({
    page,
  }) => {
    await openTv(page);
    await saysAgent(page, 'missing', 'registration_cleared');
    await expect(label(page)).toHaveText('Aceite na TV');
    await expect(notice(page)).toContainText('Permissão apagada: a TV mudou');
    await expect(sheet(page)).toBeHidden();
  });
});
