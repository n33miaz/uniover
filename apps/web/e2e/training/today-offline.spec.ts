import { Page } from '@playwright/test';
import { expect, test } from '../fixtures';
import { OTHER_DEVICE } from './support/today-seed';
import { launch, restTime } from './support/today-launch';
import {
  beginWorkout,
  concludeSet,
  fieldValue,
  finishFromDay,
  menu,
  openToday,
  tap,
} from './support/today-pages';
import { countRows, expectSynced } from './support/training-pages';

// A API é simulada pelas rotas do Playwright, que não enxergam o que passa pelo service worker.
test.use({ serviceWorkers: 'block' });

const goOffline = (page: Page) => page.evaluate(() => window.dispatchEvent(new Event('offline')));
const goOnline = (page: Page) => page.evaluate(() => window.dispatchEvent(new Event('online')));

test.describe('treino ao vivo', () => {
  test('recarregar SEM REDE no meio do treino mantém tudo; ao voltar a rede o servidor recebe cada série uma vez, em ordem', async ({
    page,
    context,
  }) => {
    const server = await launch(context, page);
    await openToday(page);
    await beginWorkout(page);

    // Duas séries com rede, a troca de exercício e então a rede cai.
    await concludeSet(page);
    await menu(page, /Substituir Exercício/);
    await page
      .getByRole('dialog', { name: 'Substituir Exercício' })
      .getByRole('button', { name: /Supino reto com halteres/ })
      .click();
    await tap(page, 'Aumentar a carga');
    await concludeSet(page);
    await expect.poll(() => server.writes('sets')).toBe(2);

    server.offline = true;
    await goOffline(page);
    await tap(page, 'Aumentar a carga');
    await concludeSet(page);
    await expect(page.locator('.set-title')).toContainText('Série 4 de 4');
    await expect(page.getByRole('heading', { name: 'Descanso' })).toBeVisible();
    // Só a série feita sem rede espera envio (as outras duas já subiram), e a tela diz isso.
    await expect(page.locator('.sending')).toContainText('1 série aguardando envio');
    expect(server.writes('sets')).toBe(2);

    // Recarrega ainda sem rede: sessão, série atual, troca e descanso continuam do aparelho.
    await page.reload();
    await expect(page.getByRole('heading', { level: 1, name: 'Treino' })).toBeVisible();
    await expect(
      page.getByRole('heading', { level: 2, name: 'Supino reto com halteres' }),
    ).toBeVisible();
    await expect(page.locator('.chips')).toContainText('trocado só hoje');
    await expect(page.locator('.set-title')).toContainText('Série 4 de 4');
    await expect(page.getByRole('heading', { name: 'Descanso' })).toBeVisible();
    await expect(restTime(page)).toHaveText(/^\d:\d\d$/);
    await expect(fieldValue(page, 'Carga')).toHaveValue('4');
    await expect(page.locator('.sending')).toContainText('1 série aguardando envio');

    // Mais uma série, ainda sem rede, depois da recarga.
    await concludeSet(page);
    await expect(page.locator('.sending')).toContainText('2 séries aguardando envio');

    // A rede volta: o servidor recebe o treino e as 4 séries, uma vez cada, na ordem.
    server.offline = false;
    await goOnline(page);
    await expect.poll(() => server.writes('sets'), { timeout: 20_000 }).toBe(4);
    await expectSynced(page);

    const puts = server.hits.filter((hit) => hit.method === 'PUT' && hit.outcome === 'executed');
    const sessions = puts.filter((hit) => /^sessions\/[^/]+$/.test(hit.path));
    const sets = puts.filter((hit) => /\/sets\//.test(hit.path));
    expect(sessions.length).toBeGreaterThanOrEqual(1);
    expect(sets).toHaveLength(4);
    // Cada pedido executado tem a sua própria chave de idempotência.
    expect(new Set(puts.map((hit) => hit.key)).size).toBe(puts.length);
    // A ordem do envio é a do uso: a sessão antes das séries, e as séries na ordem em que foram feitas.
    expect(puts.indexOf(sessions[0])).toBeLessThan(puts.indexOf(sets[0]));
    const rows = server.rows('sets').filter((row) => typeof row['position'] === 'number');
    const byPosition = [...rows].sort(
      (a, b) => (a['position'] as number) - (b['position'] as number),
    );
    const sentIds = sets.map((hit) => hit.path.split('/').pop());
    expect(sentIds).toEqual(
      byPosition
        .filter((row) => row['sessionId'] === sessions[0].path.split('/')[1])
        .map((row) => row.id),
    );
    // A série feita com o substituto foi gravada com o exercício de fato feito.
    const done = byPosition.filter((row) => row['sessionId'] === sessions[0].path.split('/')[1]);
    expect(done.map((row) => String(row['exerciseId']).endsWith('03'))).toEqual([
      false,
      true,
      true,
      true,
    ]);
  });

  test('treino inteiro SEM REDE, desde antes de iniciar: série editada, recarga no meio, fim do treino; ao voltar a rede o servidor recebe tudo uma vez, em ordem', async ({
    page,
    context,
  }) => {
    const server = await launch(context, page);
    // Com rede: catálogo, rotinas e histórico chegam ao aparelho. Daí a rede cai, ANTES de iniciar.
    await openToday(page);
    server.offline = true;
    await goOffline(page);
    await beginWorkout(page);

    await concludeSet(page); // série 1: 40 kg × 10
    await tap(page, 'Aumentar a carga');
    await concludeSet(page); // série 2: 42,5 kg × 10
    // Edita a série 1 (uma repetição a menos): vira um segundo pedido, mais novo, para a mesma série.
    await page.locator('.done .ui-row').first().click();
    const sheet = page.getByRole('dialog', { name: 'Editar Série' });
    await sheet.getByRole('button', { name: 'Diminuir as repetições' }).click();
    await sheet.getByRole('button', { name: 'Salvar' }).click();
    await expect(sheet).toBeHidden();
    await concludeSet(page); // série 3

    // Recarrega no meio, ainda sem rede: tudo continua do aparelho.
    await page.reload();
    await expect(page.locator('.set-title')).toContainText('Série 4 de 4');
    await expect(page.locator('.sending')).toContainText('3 séries aguardando envio');
    await concludeSet(page); // série 4
    await finishFromDay(page);

    await expect(page.getByRole('heading', { level: 1, name: 'Treino Concluído' })).toBeVisible();
    await expect(page.getByText('Salvo no aparelho · 4 séries aguardam envio')).toBeVisible();
    expect(server.rows('sessions').filter((row) => row['deviceId'] !== OTHER_DEVICE)).toHaveLength(
      0,
    );

    // A rede volta: o servidor passa a ter o treino encerrado e as 4 séries, cada uma uma vez.
    server.offline = false;
    await goOnline(page);
    await expect(page.getByText(/tudo sincronizado/)).toBeVisible({ timeout: 20_000 });

    const mine = server.rows('sessions').filter((row) => row['deviceId'] !== OTHER_DEVICE);
    expect(mine).toHaveLength(1);
    expect(mine[0]['finishedAt']).not.toBeNull();
    const rows = server
      .rows('sets')
      .filter((row) => row['sessionId'] === mine[0].id)
      .sort((a, b) => (a['position'] as number) - (b['position'] as number));
    expect(rows).toHaveLength(4);
    // A série editada chegou com o valor editado, e as outras com os que foram gravados.
    expect(rows.map((row) => [row['weightKg'], row['reps']])).toEqual([
      [40, 9],
      [42.5, 10],
      [42.5, 10],
      [42.5, 10],
    ]);

    const puts = server.hits.filter((hit) => hit.method === 'PUT' && hit.outcome === 'executed');
    expect(new Set(puts.map((hit) => hit.key)).size).toBe(puts.length);
    // Na ordem do uso: a abertura do treino antes de qualquer série, e o fim do treino depois de todas.
    const isSession = (path: string) => /^sessions\/[^/]+$/.test(path);
    expect(isSession(puts[0].path)).toBe(true);
    expect(isSession(puts[puts.length - 1].path)).toBe(true);
    // Cada série foi enviada uma vez (a editada, duas: o pedido original e o da edição, com chaves diferentes).
    const perSet = new Map<string, number>();
    for (const hit of puts.filter((entry) => /\/sets\//.test(entry.path))) {
      const id = hit.path.split('/').pop()!;
      perSet.set(id, (perSet.get(id) ?? 0) + 1);
    }
    expect([...perSet.values()].sort()).toEqual([1, 1, 1, 2]);
  });

  test('starts offline even when the catalog is the last to arrive', async ({ page, context }) => {
    const server = await launch(context, page);
    // O catálogo só responde bem depois de as séries estarem no aparelho: quem corta a rede ao ver as séries o perde.
    await context.route(/\/exercises(\?|$)/, async (route) => {
      await expect.poll(() => countRows(page, 'sets')).toBeGreaterThan(0);
      await new Promise((resolve) => setTimeout(resolve, 2_000));
      await route.fallback();
    });
    await openToday(page);
    server.offline = true;
    await goOffline(page);

    await expect(page.getByRole('button', { name: 'Iniciar Treino' })).toBeEnabled();
    await beginWorkout(page);
  });
});
