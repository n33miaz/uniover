import { Page } from '@playwright/test';
import { expect, test } from '../fixtures';
import { fingers, padCenter, tap } from './pc-fingers';
import { openKeys } from './pc-keys';
import { openPc } from './pc-open';
import { PcMock, READY } from './pc-mock';
import { arm, closeKeys, longPress, mockPcHouse } from './pc-page';

// A API é simulada pelas rotas do Playwright, que não enxergam o que passa pelo service worker.
test.use({ serviceWorkers: 'block' });

let pc: PcMock;

test.beforeEach(async ({ context, page }) => {
  pc = await mockPcHouse(context, page);
});

test.describe('Texto e cliques do pc.text.v2 e do pc.click.v2', () => {
  const declared = (capabilities: string[]) => {
    pc.status = { ...READY, apps: [...READY.apps], capabilities };
  };
  const edits = () => pc.sent('/text');
  const typedText = () =>
    edits()
      .map((body) => String(body['text'] ?? ''))
      .join('');

  /** Arma o Ctrl pela fileira de teclas, que só existe com o teclado do celular aberto. */
  async function armCtrl(page: Page) {
    const closed = (await page.locator('app-pc-action-bar').count()) === 0;
    await openKeys(page);
    await arm(page, 'Ctrl');
    await expect(page.locator('.armed')).toContainText('Ctrl');
    if (closed) await closeKeys(page);
  }

  async function openKeyboard(page: Page) {
    await openKeys(page);
    const field = page.getByLabel('Digitar no PC');
    await expect(field).toBeFocused();
    return field;
  }

  test.describe('digitação ao vivo num PC com pc.text.v2', () => {
    test.beforeEach(() => declared(['pc.key.v2', 'pc.text.v2']));

    test('apagar é um pedido de texto com o que apagar, sem Backspace por tecla', async ({
      page,
    }) => {
      await openPc(page);
      const field = await openKeyboard(page);
      await field.pressSequentially('abc');
      await expect.poll(typedText).toBe('abc');
      await field.press('Backspace');
      await expect.poll(() => edits().some((body) => body['erase'] === 1)).toBe(true);
      expect(pc.sent('/key')).toEqual([]);
    });

    test('envia a composição antes de concluir e aplica a autocorreção uma vez', async ({
      page,
    }) => {
      await openPc(page);
      const field = await openKeyboard(page);
      const padding = await field.inputValue();
      await field.dispatchEvent('compositionstart');
      for (const value of ['o', 'ol', 'ola']) {
        await field.evaluate((element: HTMLTextAreaElement, nextValue) => {
          element.value = nextValue;
          element.dispatchEvent(
            new InputEvent('input', {
              bubbles: true,
              inputType: 'insertCompositionText',
              isComposing: true,
            }),
          );
        }, padding + value);
        await expect.poll(typedText).toBe(value);
      }
      await field.evaluate((element: HTMLTextAreaElement, nextValue) => {
        element.value = nextValue;
        element.dispatchEvent(
          new InputEvent('input', {
            bubbles: true,
            inputType: 'insertCompositionText',
            isComposing: true,
          }),
        );
        element.dispatchEvent(new CompositionEvent('compositionend', { data: 'olá' }));
      }, padding + 'olá');
      await expect
        .poll(edits)
        .toEqual([{ text: 'o' }, { text: 'l' }, { text: 'a' }, { erase: 1, text: 'á' }]);
    });

    test('uma palavra trocada é um pedido só: apagar e digitar juntos', async ({ page }) => {
      await openPc(page);
      const field = await openKeyboard(page);
      await field.pressSequentially('casa');
      await expect.poll(typedText).toBe('casa');
      const before = edits().length;
      // Selecionar tudo e digitar por cima: a diferença apaga o que havia e digita o novo, num pedido só.
      await field.press('ControlOrMeta+a');
      await page.keyboard.insertText('rua');
      await expect.poll(() => edits().length).toBe(before + 1);
      expect(edits().at(-1)).toEqual({ erase: 4, text: 'rua' });
      expect(pc.sent('/key')).toEqual([]);
    });

    test('um texto colado com várias linhas leva o Enter junto, no pedido do texto', async ({
      page,
    }) => {
      await openPc(page);
      await openKeyboard(page);
      await page.keyboard.insertText('um\ndois');
      await expect.poll(() => edits()).toEqual([{ text: 'um', key: 'ENTER' }, { text: 'dois' }]);
      expect(pc.sent('/key')).toEqual([]);
    });

    test('com a rede lenta uma rajada digitada e apagada custa poucos pedidos', async ({
      page,
    }) => {
      pc.commandDelayMs = 300;
      await openPc(page);
      const field = await openKeyboard(page);
      await field.pressSequentially('abcdefghij', { delay: 20 });
      await expect.poll(typedText).toBe('abcdefghij');
      const before = edits().length;
      // O primeiro apagar sai na hora; os dois seguintes chegam com ele em voo e saem juntos, num pedido só.
      await field.press('Backspace');
      await field.press('Backspace');
      await field.press('Backspace');
      await expect
        .poll(() => edits().reduce((sum, body) => sum + Number(body['erase'] ?? 0), 0))
        .toBe(3);
      expect(edits().length - before).toBeLessThanOrEqual(2);
      expect(pc.sent('/key')).toEqual([]);
    });
  });

  test('num PC sem pc.text.v2 apagar segue sendo uma tecla Backspace por caractere', async ({
    page,
  }) => {
    declared(['pc.key.v2']);
    await openPc(page);
    const field = await openKeyboard(page);
    await field.pressSequentially('ab');
    await expect.poll(typedText).toBe('ab');
    await field.press('Backspace');
    await expect.poll(() => pc.sent('/key')).toEqual([{ key: 'BACKSPACE' }]);
    expect(edits().some((body) => 'erase' in body)).toBe(false);
  });

  test.describe('toques num PC com pc.click.v2', () => {
    test.beforeEach(() => declared(['pc.key.v2', 'pc.click.v2']));

    test('o segundo toque de um toque duplo leva o intervalo medido desde o primeiro', async ({
      page,
    }) => {
      await openPc(page);
      const { x, y } = await padCenter(page);
      await fingers(page, [
        { type: 'down', id: 1, x, y },
        { type: 'up', id: 1, x, y, wait: 40 },
        { type: 'down', id: 1, x: x + 2, y, wait: 90 },
        { type: 'up', id: 1, x: x + 2, y, wait: 40 },
      ]);
      await expect.poll(() => pc.sent('/click').length).toBe(2);
      const [first, second] = pc.sent('/click');
      expect(first).toEqual({ button: 'LEFT' });
      expect(second).toMatchObject({ button: 'LEFT' });
      // O intervalo é entre as duas saídas do dedo: uns 130 ms (a espera real do navegador varia).
      expect(Number(second['gapMs'])).toBeGreaterThanOrEqual(100);
      expect(Number(second['gapMs'])).toBeLessThanOrEqual(300);
    });

    test('com a escolha ligada, o segundo toque rápido é o botão direito, sem intervalo', async ({
      page,
    }) => {
      await openPc(page);
      await page.getByRole('button', { name: 'Ajustes do touchpad' }).click();
      const sheet = page.getByRole('dialog', { name: 'Ajustes' });
      await sheet.getByRole('button', { name: 'Mais Ajustes' }).click();
      await sheet.getByRole('switch', { name: 'Toque duplo é o botão direito' }).check();
      await sheet.getByRole('button', { name: 'Fechar', exact: true }).click();
      await expect(sheet).toHaveCount(0);
      const { x, y } = await padCenter(page);
      await fingers(page, [
        { type: 'down', id: 1, x, y },
        { type: 'up', id: 1, x, y, wait: 40 },
        { type: 'down', id: 1, x: x + 2, y, wait: 90 },
        { type: 'up', id: 1, x: x + 2, y, wait: 40 },
      ]);
      await expect.poll(() => pc.sent('/click')).toEqual([{ button: 'LEFT' }, { button: 'RIGHT' }]);
    });

    test('um toque comum não leva intervalo nem modificador', async ({ page }) => {
      await openPc(page);
      const { x, y } = await padCenter(page);
      await tap(page, x, y);
      await expect.poll(() => pc.sent('/click')).toEqual([{ button: 'LEFT' }]);
    });

    test('o Ctrl armado vale para o toque (Ctrl+clique) e se solta', async ({ page }) => {
      await openPc(page);
      await armCtrl(page);
      const { x, y } = await padCenter(page);
      await tap(page, x, y);
      await expect.poll(() => pc.sent('/click')).toEqual([{ button: 'LEFT', modifiers: ['CTRL'] }]);
      await expect(page.locator('.armed')).toHaveCount(0);
      // O toque seguinte (depois do tempo do toque duplo) já é comum. O tempo é o que se testa: passa de doubleTapMs
      // (300), medido pelo `timeStamp` real dos eventos, que o relógio falso não controla.
      await page.waitForTimeout(350);
      await tap(page, x, y);
      await expect
        .poll(() => pc.sent('/click'))
        .toEqual([{ button: 'LEFT', modifiers: ['CTRL'] }, { button: 'LEFT' }]);
    });

    test('o Ctrl armado vale para os DOIS toques de um toque duplo, e o segundo leva o intervalo', async ({
      page,
    }) => {
      await openPc(page);
      await armCtrl(page);
      const { x, y } = await padCenter(page);
      await fingers(page, [
        { type: 'down', id: 1, x, y },
        { type: 'up', id: 1, x, y, wait: 40 },
        { type: 'down', id: 1, x: x + 2, y, wait: 90 },
        { type: 'up', id: 1, x: x + 2, y, wait: 40 },
      ]);
      await expect.poll(() => pc.sent('/click').length).toBe(2);
      const [first, second] = pc.sent('/click');
      expect(first).toEqual({ button: 'LEFT', modifiers: ['CTRL'] });
      expect(second).toMatchObject({ button: 'LEFT', modifiers: ['CTRL'] });
      expect(Number(second['gapMs'])).toBeGreaterThanOrEqual(100);
      await expect(page.locator('.armed')).toHaveCount(0);
      // Um toque comum depois, fora do tempo do toque duplo, já não leva o Ctrl. Passa de doubleTapMs (300), pelo
      // `timeStamp` real dos eventos.
      await page.waitForTimeout(350);
      await tap(page, x, y);
      await expect.poll(() => pc.sent('/click').length).toBe(3);
      expect(pc.sent('/click')[2]).toEqual({ button: 'LEFT' });
    });

    test('arrastar nunca leva modificador, mesmo com Ctrl armado', async ({ page }) => {
      await openPc(page);
      await armCtrl(page);
      const { x, y } = await padCenter(page);
      await longPress(page, x, y);
      await page.mouse.up();
      await expect
        .poll(() => pc.sent('/click'))
        .toEqual([
          { button: 'LEFT', action: 'DOWN' },
          { button: 'LEFT', action: 'UP' },
        ]);
    });
  });

  test('num PC sem pc.click.v2 o toque sai como sempre e o Ctrl armado segue armado', async ({
    page,
  }) => {
    declared(['pc.key.v2']);
    await openPc(page);
    await armCtrl(page);
    const { x, y } = await padCenter(page);
    await fingers(page, [
      { type: 'down', id: 1, x, y },
      { type: 'up', id: 1, x, y, wait: 40 },
      { type: 'down', id: 1, x: x + 2, y, wait: 90 },
      { type: 'up', id: 1, x: x + 2, y, wait: 40 },
    ]);
    await expect.poll(() => pc.sent('/click')).toEqual([{ button: 'LEFT' }, { button: 'LEFT' }]);
    await expect(page.locator('.armed')).toContainText('Ctrl');
  });
});
