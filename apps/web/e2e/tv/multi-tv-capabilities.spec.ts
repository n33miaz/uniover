import { join } from 'node:path';
import { expect, expectNoHorizontalScroll, screenshot, test } from '../fixtures';
import { afterFrames, settle } from '../screens/screen-helpers';
import { MockTv } from './tv-mock';
import {
  CASA,
  RAPHAEL,
  ALONE,
  withHome,
  tv,
  useMultiTvSetup,
  serve,
  openTv,
  pickTv,
  menuDialogOpen,
  SHOTS,
  menuDialog,
} from './multi-tv-setup';

useMultiTvSetup();

test.describe('capacidades da TV', () => {
  test('uma Samsung não tem teclado nem limpeza, e uma Android tem os dois', async ({
    page,
  }, info) => {
    serve([CASA, RAPHAEL]);
    await openTv(page, 'Casa');
    await expect(page.getByRole('button', { name: 'Teclado', exact: true })).toBeVisible();
    await menuDialogOpen(page);
    await expect(
      menuDialog(page).getByRole('button', { name: 'Limpar', exact: true }),
    ).toBeVisible();
    await menuDialog(page).getByRole('button', { name: 'Apps da TV', exact: true }).click();
    const apps = page.getByRole('dialog', { name: 'Apps da TV' });
    await expect(apps).toBeVisible();
    await expect(apps.getByRole('button', { name: 'Limpar a TV' })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(apps).toBeHidden();

    await pickTv(page, 'Raphael');
    await expect(page.getByRole('heading', { level: 1, name: 'Raphael' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Teclado', exact: true })).toHaveCount(0);
    // Seis botões redondos em duas fileiras de três, sem célula vazia; nenhum extra entra sozinho.
    await expect(page.locator('.round-grid .round')).toHaveCount(6);
    await expect(
      page.locator('.round-grid').getByRole('button', { name: 'Entradas', exact: true }),
    ).toHaveCount(0);
    await expect(page.getByRole('img', { name: 'Volume 7' })).toBeVisible();
    const rows = await page.locator('.round-grid .round').evaluateAll((buttons) => {
      const byTop = new Map<number, number[]>();
      for (const button of buttons) {
        const box = button.getBoundingClientRect();
        const top = Math.round(box.top);
        byTop.set(top, [...(byTop.get(top) ?? []), Math.round(box.left)]);
      }
      return [...byTop.values()].map((row) => row.sort((a, b) => a - b));
    });
    expect(rows.map((row) => row.length)).toEqual([3, 3]);
    expect(rows[1]).toEqual(rows[0]);
    await expectNoHorizontalScroll(page);
    await screenshot(page, join(SHOTS, 'tv-samsung-after', `${info.project.name}.png`));

    // Os apps seguem (a Samsung os abre pelo canal dela); o que some é a limpeza.
    await menuDialogOpen(page);
    await expect(menuDialog(page).getByRole('button', { name: 'Limpar', exact: true })).toHaveCount(
      0,
    );
    await menuDialog(page).getByRole('button', { name: 'Apps da TV', exact: true }).click();
    await expect(apps).toBeVisible();
    await expect(apps.getByRole('button', { name: 'Limpar a TV' })).toHaveCount(0);
    // O modal Apps atualiza a lista automaticamente ao abrir; não há botão "Atualizar lista".
    await expect(apps.getByRole('button', { name: 'Atualizar lista' })).toHaveCount(0);
  });

  test('os botões extras: Personalizar escolhe, a grade se completa e o resto fica em Mais botões', async ({
    page,
  }, info) => {
    serve(withHome(ALONE));
    await openTv(page, 'Raphael');
    const grid = page.locator('.round-grid .round');
    await expect(grid).toHaveCount(6);

    await menuDialogOpen(page);
    await menuDialog(page).getByRole('button', { name: 'Personalizar', exact: true }).click();
    const sheet = page.getByRole('dialog', { name: 'Personalizar' });
    await expect(sheet).toBeVisible();
    const chips = sheet.getByRole('group', { name: 'Botões extras' });
    for (const name of ['Entradas', 'Guia']) {
      await expect(chips.getByRole('button', { name, exact: true })).toHaveAttribute(
        'aria-pressed',
        'false',
      );
    }
    await chips.scrollIntoViewIfNeeded();
    await screenshot(page, join(SHOTS, 'tv-samsung-personalizar', `${info.project.name}.png`));

    // Escolher o Guia o põe na tela principal; a fileira se completa com os extras mais importantes.
    await chips.getByRole('button', { name: 'Guia', exact: true }).click();
    await expect(chips.getByRole('button', { name: 'Guia', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await sheet.getByRole('button', { name: 'Concluir' }).click();
    await expect(sheet).toBeHidden();
    await expect(grid).toHaveCount(9);
    await expect(
      page.locator('.round-grid').getByRole('button', { name: 'Guia', exact: true }),
    ).toBeVisible();

    // Tocar no botão manda a tecla.
    await page.locator('.round-grid').getByRole('button', { name: 'Guia', exact: true }).click();
    await expect.poll(() => tv.keysSent()).toContain('GUIDE');

    // O que ficou de fora está em Mais botões.
    await menuDialogOpen(page);
    await menuDialog(page).getByRole('button', { name: 'Mais botões', exact: true }).click();
    const more = page.getByRole('dialog', { name: 'Mais botões' });
    await expect(more).toBeVisible();
    await expect(more.getByRole('button', { name: 'Vermelho', exact: true })).toBeVisible();
    await expect(more.getByRole('button', { name: 'Guia', exact: true })).toHaveCount(0);
    await settle(page);
    await screenshot(page, join(SHOTS, 'tv-samsung-mais-botoes', `${info.project.name}.png`));
    await more.getByRole('button', { name: 'Vermelho', exact: true }).click();
    await expect.poll(() => tv.keysSent()).toContain('RED');
    await expectNoHorizontalScroll(page);
  });

  test('a grade fecha sem célula vazia com o agente antigo e com o novo, em qualquer tamanho', async ({
    page,
  }, info) => {
    // O desenho da grade não depende do movimento; sem ele cada recarga não espera a volta do brilho do anel.
    // O desenho da grade não depende do movimento; sem ele cada recarga não espera a volta do brilho do anel.
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const oldAgent: MockTv = {
      ...ALONE,
      capabilities: ['transport.keepalive.v1', 'tv.remote', 'tv.kind.samsung'],
      state: { ...ALONE.state!, volume: null },
    };
    const cases = [
      { label: 'novo', tvs: withHome(ALONE), prefs: {} },
      { label: 'novo-grande', tvs: withHome(ALONE), prefs: { buttonSize: 'large' } },
      { label: 'novo-fileira', tvs: withHome(ALONE), prefs: { pillLayout: 'row' } },
      { label: 'antigo', tvs: withHome(oldAgent), prefs: {} },
      { label: 'antigo-grande', tvs: withHome(oldAgent), prefs: { buttonSize: 'large' } },
      { label: 'antigo-fileira', tvs: withHome(oldAgent), prefs: { pillLayout: 'row' } },
      { label: 'antigo-sem-midia', tvs: withHome(oldAgent), prefs: { showMedia: false } },
    ];
    for (const item of cases) {
      serve(item.tvs);
      await openTv(page, 'Raphael');
      await page.evaluate(
        (prefs) =>
          localStorage.setItem(
            `uniover.tv.prefs.v2.${localStorage.getItem('uniover.account-id') ?? ''}`,
            JSON.stringify(prefs),
          ),
        item.prefs,
      );
      await page.reload();
      await expect(page.getByRole('heading', { level: 1, name: 'Raphael' })).toBeVisible();
      await afterFrames(page);
      const running = await page.evaluate(() =>
        document
          .getAnimations()
          .filter(
            (a) =>
              a.playState === 'running' && a.effect?.getComputedTiming().iterations !== Infinity,
          )
          .map((a) => (a instanceof CSSAnimation ? a.animationName : a.id)),
      );
      expect(running, `${item.label}: animações finitas esperadas pelo settle`).toEqual([]);
      await settle(page);

      const layout = await page.locator('.round-grid .round').evaluateAll((buttons) => {
        const grid = buttons[0]!.parentElement!;
        const columns = getComputedStyle(grid).gridTemplateColumns.split(' ').length;
        const rows = new Map<number, number>();
        for (const button of buttons) {
          const top = Math.round(button.getBoundingClientRect().top);
          rows.set(top, (rows.get(top) ?? 0) + 1);
        }
        return {
          total: buttons.length,
          perRow: [...rows.values()],
          display: getComputedStyle(grid).display,
          columns,
        };
      });
      // Toda fileira tem o mesmo número de botões: nenhuma célula vazia, nem no meio nem no fim.
      expect(new Set(layout.perRow).size, `${item.label}: ${JSON.stringify(layout)}`).toBe(1);
      await expectNoHorizontalScroll(page);
      await screenshot(
        page,
        join(SHOTS, 'tv-samsung-grade', `${item.label}-${info.project.name}.png`),
      );
    }

    // Os botões que o dono citou estão na tela principal de uma Samsung de agente novo.
    serve(withHome(ALONE));
    await page.evaluate(() =>
      localStorage.removeItem(
        `uniover.tv.prefs.v2.${localStorage.getItem('uniover.account-id') ?? ''}`,
      ),
    );
    await openTv(page, 'Raphael');
    for (const name of ['Configurações da TV', 'Próximo canal', 'Canal anterior', 'Pausar']) {
      await expect(page.getByRole('button', { name, exact: true }).first()).toBeVisible();
    }
  });

  test('o volume lido aparece no contador, e sem leitura o contador mostra o alto-falante', async ({
    page,
  }) => {
    serve(withHome(ALONE));
    await openTv(page, 'Raphael');
    await expect(page.getByRole('img', { name: 'Volume 7' })).toBeVisible();
    serve(withHome({ ...ALONE, state: { ...ALONE.state!, volume: null } }));
    await openTv(page, 'Raphael');
    await expect(page.getByRole('img', { name: 'Volume sem leitura' })).toBeVisible();
    // Sem leitura não há número: só os traços no lugar dos algarismos.
    await expect(page.locator('.pill.volume .level strong:not(.unread)')).toHaveCount(0);
    await expect(page.locator('.pill.volume .level strong.unread')).toHaveText(/^–+$/);
  });

  test('com o computador desligado a TV não perde botões (a API não sabe o que ele faz)', async ({
    page,
  }) => {
    serve([{ ...CASA, online: false, kind: null, capabilities: [] }, RAPHAEL]);
    await openTv(page, 'Casa');
    await expect(page.getByRole('button', { name: 'Teclado', exact: true })).toBeVisible();
  });
});
