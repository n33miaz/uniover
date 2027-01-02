import { TestBed } from '@angular/core/testing';
import { ModuleRegistry } from '../../core/modules/module-registry';
import { setupHomePage } from './home-page.setup';

describe('HomePage', () => {
  const { loading, setPc, KEY, render, titles, WORKING, storeAll } = setupHomePage();

  it('troca os espaços reservados pelo conteúdo sem apagar os cartões já disponíveis', async () => {
    loading.set(true);
    const { el } = await render();
    expect(el.querySelectorAll('.hero .ui-skeleton')).toHaveLength(2);
    // Conectar o PC, TV, Treino, Compras, Vídeos = 5 cartões.
    expect(el.querySelectorAll('article.card')).toHaveLength(5);
    loading.set(false);
    expect((await render()).el.querySelectorAll('.hero .ui-skeleton')).toHaveLength(0);
  });

  it('shows a friendly empty state when every module is hidden, and it opens the editor', async () => {
    // Com PC conectado, o cartão "Conectar o PC" some e a grade fica vazia.
    setPc(true);
    storeAll(() => false);
    const { fixture, el } = await render();
    expect(el.querySelectorAll('article.card')).toHaveLength(0);
    expect(el.querySelector('.empty')?.textContent).toContain('Nenhum Módulo na Início');
    // The button is the way: no sentence sends the person to another one.
    expect(el.querySelector('.empty')?.textContent).not.toContain('Use Editar');
    el.querySelector<HTMLButtonElement>('.empty-action')!.click();
    await fixture.whenStable();
    expect(el.querySelector('dialog')?.hasAttribute('open')).toBe(true);
  });

  it('opens the edit sheet, where each change is valid at once, with Concluir and with Esc', async () => {
    // Com PC conectado, o cartão "Conectar o PC" some, mas "Controle do PC" aparece.
    setPc(true);
    const { fixture, el } = await render();
    const press = async (selector: string, index = 0) => {
      el.querySelectorAll<HTMLButtonElement>(selector)[index].click();
      await fixture.whenStable();
    };

    expect(el.querySelector('app-home-edit-sheet')).toBeNull();
    await press('button.edit');
    const sheet = el.querySelector<HTMLDialogElement>('dialog')!;
    expect(sheet.hasAttribute('open')).toBe(true);
    expect(sheet.querySelector('.done')?.textContent?.trim()).toBe('Concluir');

    await press('.moves .down'); // desce a TV
    // A Início já mudou, atrás da folha aberta. Com PC conectado, "Controle do PC" aparece na grade.
    expect(titles(el)).toEqual(['Treino', 'TV', 'Compras', 'Vídeos', 'PC']);
    expect(JSON.parse(localStorage.getItem(KEY)!)[0].id).toBe('training');
    expect(el.querySelector('app-home-edit-sheet')).not.toBeNull();
    sheet.dispatchEvent(new Event('cancel', { cancelable: true }));
    await fixture.whenStable();
    expect(el.querySelector('app-home-edit-sheet')).toBeNull();
    expect(titles(el)).toEqual(['Treino', 'TV', 'Compras', 'Vídeos', 'PC']);

    await press('button.edit');
    await press('.restore');
    await press('.done'); // Concluir
    expect(el.querySelector('app-home-edit-sheet')).toBeNull();
    expect(titles(el)).toEqual([...WORKING, 'PC']);
  });

  it('saving the sheet keeps the choice of a module it does not show', async () => {
    // Sem a resposta do PC o módulo fica fora da folha.
    setPc(null);
    const [tv, ...rest] = TestBed.inject(ModuleRegistry).modules.map((m) => m.id);
    const order = [tv, 'pc', ...rest.filter((id) => id !== 'pc')];
    localStorage.setItem(
      KEY,
      JSON.stringify(order.map((id) => ({ id, size: 'small', enabled: id !== 'pc' }))),
    );
    const { fixture, el } = await render();

    el.querySelector<HTMLButtonElement>('button.edit')!.click();
    await fixture.whenStable();
    el.querySelector<HTMLInputElement>('.show input')!.click();
    await fixture.whenStable();

    const saved = JSON.parse(localStorage.getItem(KEY)!) as { id: string; enabled: boolean }[];
    expect(saved).toHaveLength(order.length);
    expect(saved[0]).toMatchObject({ id: tv, enabled: false });
    expect(saved[1]).toMatchObject({ id: 'pc', enabled: false });
  });
});
