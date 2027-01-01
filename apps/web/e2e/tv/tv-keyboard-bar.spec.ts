import { expectNoHorizontalScroll, expect, screenshot, test } from '../fixtures';
import {
  button,
  expectNoSeriousViolations,
  flushRequests,
  keyboardDialog,
  keyboardField,
  openKeyboard,
  openTv,
  sendState,
  settleMotion,
  setupTvControl,
  tv,
} from './tv-control';

setupTvControl();

test.describe('barra do Teclado', () => {
  const texts = () => tv.requests.filter((r) => r.path === '/text').map((r) => r.body?.['text']);

  // O envio do texto junta as letras por tempo: o relógio falso entra antes da navegação e o teste o avança.
  test.beforeEach(async ({ page }) => {
    await page.clock.install();
  });

  test('com a barra aberta o toque no controle chega à TV e o foco fica no campo', async ({
    page,
  }) => {
    await openTv(page);
    await openKeyboard(page);
    await button(page, 'OK').click();
    await expect.poll(() => tv.keysSent()).toEqual(['OK']);
    await expect(keyboardDialog(page)).toBeVisible();
    await expect(keyboardField(page)).toBeFocused();
  });

  test('digitar no campo, com Enter, espaço, setas e apagar, nunca aperta tecla da TV', async ({
    page,
  }) => {
    await openTv(page);
    // Digita logo depois do toque no Teclado, sem esperar o painel: a corrida entre o toque e o foco no campo.
    await button(page, 'Teclado').click();
    await page.keyboard.type('ab c');
    await expect(keyboardField(page)).toBeFocused();
    for (const key of [
      'Enter',
      'Space',
      'ArrowUp',
      'ArrowDown',
      'ArrowLeft',
      'ArrowRight',
      'Backspace',
      'Home',
      'End',
      'Tab',
      'Shift+Tab',
    ]) {
      // O Enter larga o campo: cada tecla é apertada com o foco nele.
      await keyboardField(page).focus();
      await page.keyboard.press(key);
    }
    // O teclado virtual do celular chega como texto inserido (sem tecla): nada disso vira comando.
    await keyboardField(page).focus();
    await page.keyboard.insertText(' ok');
    await page.keyboard.press('Enter');
    await page.clock.runFor(2_000);
    expect(tv.keysSent()).toEqual([]);
    // Pronto devolve o foco ao botão do Teclado: Enter e setas ali não chegam ao direcional nem aos atalhos.
    await button(keyboardDialog(page), 'Pronto, fechar').click();
    await expect(keyboardDialog(page)).toHaveCount(0);
    for (const key of ['ArrowUp', 'ArrowLeft', 'ArrowRight', 'ArrowDown']) {
      await page.keyboard.press(key);
    }
    expect(tv.keysSent()).toEqual([]);
    expect(texts().length).toBeGreaterThan(0);
  });

  test('sem o agente a barra já mostra que o texto não chega, antes de digitar, e nada é enviado', async ({
    page,
  }, info) => {
    await openTv(page);
    await sendState(page, { agentOnline: false, connection: 'disconnected', volume: null });
    await openKeyboard(page);
    await expect(keyboardDialog(page).getByRole('status')).toHaveText(
      'O texto não está chegando à TV.',
    );
    await expect(keyboardDialog(page).locator('.field')).toHaveAttribute('data-state', 'trouble');
    await settleMotion(page);
    await screenshot(page, `test-results/tv-keyboard-agent-off-${info.project.name}.png`);
    await expectNoSeriousViolations(page);
    expect(texts()).toEqual([]);
  });

  test('a barra tem só o campo, já com o foco, no lugar do cabeçalho', async ({ page }, info) => {
    await openTv(page);
    await openKeyboard(page);
    await expect(keyboardField(page)).toBeFocused();
    await expect(keyboardDialog(page).getByRole('button')).toHaveCount(1);
    await expect(keyboardDialog(page).getByRole('heading')).toHaveCount(0);
    const card = (await keyboardDialog(page).boundingBox())!;
    expect(card.y + card.height).toBeLessThan(80);
    await expectNoHorizontalScroll(page);
    await settleMotion(page);
    await screenshot(page, `test-results/tv-keyboard-${info.project.name}.png`);
    await expectNoSeriousViolations(page);
  });

  test('o texto vai para a TV enquanto se digita, sem Enviar nem OK, e o campo não limpa', async ({
    page,
  }, info) => {
    await openTv(page);
    await openKeyboard(page);
    const field = keyboardField(page);
    // Digitação seguida: a primeira letra vai na hora e o resto se junta; o último envio tem o texto completo.
    await page.keyboard.type('batman', { delay: 40 });
    await expect.poll(() => texts().at(-1)).toBe('batman');
    // Cada envio é um prefixo do que se digitou, cada vez maior: nunca um pedaço solto, nem o mesmo texto de novo.
    const sent = texts() as string[];
    expect(sent[0]).toBe('b');
    sent.forEach((text, index) => {
      expect('batman'.startsWith(text)).toBe(true);
      if (index > 0) expect(text.length).toBeGreaterThan(sent[index - 1].length);
    });
    await page.clock.runFor(700);
    await flushRequests(page);
    expect(texts()).toEqual(sent);
    await expect(field).toHaveValue('batman');
    await settleMotion(page);
    await screenshot(page, `test-results/tv-keyboard-typed-${info.project.name}.png`);
    await expectNoSeriousViolations(page);
  });

  test('com pausas entre as letras o app manda o texto completo a cada pausa, nunca só o pedaço novo', async ({
    page,
  }) => {
    await openTv(page);
    await openKeyboard(page);
    for (const [index, letter] of ['b', 'a', 't'].entries()) {
      await page.keyboard.type(letter);
      // A pausa entre as letras: o relógio passa do prazo de junção e o envio dessa letra chega ao mock.
      await page.clock.runFor(450);
      await expect.poll(() => texts().length).toBe(index + 1);
    }
    expect(texts()).toEqual(['b', 'ba', 'bat']);
    // Apagar uma letra também sincroniza (o texto da TV passa a ser o do campo).
    await page.keyboard.press('Backspace');
    await expect.poll(() => texts()).toEqual(['b', 'ba', 'bat', 'ba']);
  });

  test('apagar até esvaziar manda o texto vazio para a TV, que apaga o que o agente digitou', async ({
    page,
  }) => {
    await openTv(page);
    await openKeyboard(page);
    const field = keyboardField(page);
    await field.fill('bat');
    await expect.poll(() => texts()).toEqual(['bat']);
    for (let i = 0; i < 3; i++) await page.keyboard.press('Backspace');
    await expect(field).toHaveValue('');
    // O último pedido é o vazio (os do meio podem ter se juntado).
    await expect.poll(() => texts().at(-1)).toBe('');
    const sent = texts() as string[];
    sent.forEach((text) => expect('bat'.startsWith(text)).toBe(true));
    await page.clock.runFor(700);
    await flushRequests(page);
    expect(texts()).toEqual(sent);
  });

  test('apagar tudo de uma vez também manda o texto vazio', async ({ page }) => {
    await openTv(page);
    await openKeyboard(page);
    const field = keyboardField(page);
    await field.fill('bat');
    await expect.poll(() => texts()).toEqual(['bat']);
    await field.fill('');
    await expect.poll(() => texts()).toEqual(['bat', '']);
    await page.clock.runFor(700);
    await flushRequests(page);
    expect(texts()).toEqual(['bat', '']);
  });

  test('uma rajada de letras sai em poucas requisições, a primeira na hora e a última com o texto final', async ({
    page,
  }) => {
    await openTv(page);
    await openKeyboard(page);
    const field = keyboardField(page);
    // Tudo dentro de uma tarefa só do navegador: nenhuma resposta chega no meio, então o resultado não depende de tempo.
    await field.evaluate((element: HTMLInputElement) => {
      for (const text of ['a', 'ab', 'abc', 'abcd', 'abcde', 'abcdef']) {
        element.value = text;
        element.dispatchEvent(new Event('input', { bubbles: true }));
      }
    });
    await expect.poll(() => texts().at(-1)).toBe('abcdef');
    // A primeira letra foi na hora; as outras cinco viraram uma requisição só (uma em voo por vez).
    expect(texts()).toEqual(['a', 'abcdef']);
    await page.clock.runFor(700);
    await flushRequests(page);
    expect(texts()).toEqual(['a', 'abcdef']);
  });

  test('Limpar esvazia o campo do celular e o da TV, e Pronto fecha o painel, enviando o que faltava', async ({
    page,
  }) => {
    await openTv(page);
    await openKeyboard(page);
    const field = keyboardField(page);
    await field.fill('bat');
    await expect.poll(() => texts()).toEqual(['bat']);
    await button(keyboardDialog(page), 'Limpar').click();
    await expect(field).toHaveValue('');
    await expect.poll(() => texts()).toEqual(['bat', '']);
    await page.clock.runFor(600);
    await flushRequests(page);
    expect(texts()).toEqual(['bat', '']);

    // Duas mudanças seguidas e o painel fecha: o que ainda esperava a cauda não se perde.
    await field.evaluate((element: HTMLInputElement) => {
      for (const text of ['x', 'xy']) {
        element.value = text;
        element.dispatchEvent(new Event('input', { bubbles: true }));
      }
    });
    await button(keyboardDialog(page), 'Pronto, fechar').click();
    await expect(keyboardDialog(page)).toHaveCount(0);
    await expect(page).toHaveURL(/\/tv\/$/);
    await expect(button(page, 'Teclado')).toBeFocused();
    await expect.poll(() => texts().at(-1)).toBe('xy');
    expect(texts()).toEqual(['bat', '', 'x', 'xy']);
  });

  test('abrir e fechar o painel sem digitar não manda nada', async ({ page }) => {
    await openTv(page);
    await openKeyboard(page);
    await page.keyboard.press('Escape');
    await expect(keyboardDialog(page)).toHaveCount(0);
    await page.clock.runFor(400);
    await flushRequests(page);
    expect(texts()).toEqual([]);
  });

  test('o painel fica aberto sobre o controle: dá para digitar e fechar sem trocar de tela', async ({
    page,
  }) => {
    await openTv(page);
    await openKeyboard(page);
    await keyboardField(page).fill('oi');
    await expect.poll(() => texts()).toEqual(['oi']);
    // O controle segue por trás (o endereço não mudou) e volta inteiro ao fechar.
    await expect(page).toHaveURL(/\/tv\/$/);
    await page.keyboard.press('Escape');
    await expect(keyboardDialog(page)).toHaveCount(0);
    await button(page, 'Voltar').click();
    await expect.poll(() => tv.keysSent()).toEqual(['BACK']);
  });

  test('o que passa de 200 caracteres não entra no campo, e o resto vai', async ({ page }) => {
    await openTv(page);
    await openKeyboard(page);
    await keyboardField(page).fill('a'.repeat(201));
    await expect(keyboardField(page)).toHaveValue('a'.repeat(200));
    await expect.poll(() => texts()).toEqual(['a'.repeat(200)]);
  });

  test('uma falha não mostra palavra nenhuma, não perde o texto e tenta de novo sozinha', async ({
    page,
  }) => {
    await openTv(page);
    await openKeyboard(page);
    const field = keyboardField(page);
    const state = keyboardDialog(page).locator('.field');
    tv.commandFailure = { status: 504, kind: 'agent-timeout' };
    await field.fill('bat');
    await expect(state).toHaveAttribute('data-state', 'trouble');
    await expect(page.getByText('A TV não respondeu a tempo.', { exact: false })).toHaveCount(0);
    await expect(page.getByRole('alert')).toHaveCount(0);
    await expect(field).toHaveValue('bat');

    tv.commandFailure = null;
    await page.clock.runFor(1_000);
    await expect.poll(() => texts()).toEqual(['bat', 'bat']);
    await expect(state).not.toHaveAttribute('data-state', 'trouble');
    await expect(field).toHaveValue('bat');
  });
});
