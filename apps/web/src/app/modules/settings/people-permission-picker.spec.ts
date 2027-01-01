import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { COMPLETE_ACCESS, TRAINING_ONLY, TV_CONTROL_ONLY } from './people-permissions';
import { PeoplePermissionPicker } from './people-permission-picker';

@Component({
  selector: 'app-picker-host',
  imports: [PeoplePermissionPicker],
  template: `<app-people-permission-picker [(permissions)]="list" [allowed]="allowed()" />`,
})
class Host {
  readonly list = signal<readonly string[]>([...TV_CONTROL_ONLY]);
  readonly allowed = signal<readonly string[] | null>(null);
}

describe('PeoplePermissionPicker', () => {
  async function render(
    initial: readonly string[] = TV_CONTROL_ONLY,
    allowed: readonly string[] | null = null,
  ) {
    const fixture = TestBed.createComponent(Host);
    fixture.componentInstance.list.set([...initial]);
    fixture.componentInstance.allowed.set(allowed);
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    const options = () =>
      Array.from(el.querySelectorAll<HTMLElement>('label.option')).map((row) => ({
        text: row.querySelector('.option-title')?.textContent?.trim(),
        input: row.querySelector<HTMLInputElement>('input')!,
      }));
    const option = (text: string) => options().find((o) => o.text === text)!.input;
    const flip = async (text: string) => {
      option(text).click();
      await fixture.whenStable();
    };
    const model = (text: string) =>
      Array.from(el.querySelectorAll<HTMLLabelElement>('label.model')).find(
        (label) => label.textContent?.trim() === text,
      )!;
    const chosenModel = () =>
      Array.from(el.querySelectorAll<HTMLLabelElement>('label.model'))
        .filter((label) => label.querySelector('input')!.checked)
        .map((label) => label.textContent?.trim());
    const pick = async (text: string) => {
      model(text).querySelector('input')!.click();
      await fixture.whenStable();
    };
    const list = () => fixture.componentInstance.list();
    return { fixture, el, options, option, flip, model, chosenModel, pick, list };
  }

  it('lists the ready-made models first, then the TV and the Training in plain words', async () => {
    const { el, options } = await render();
    expect(
      Array.from(el.querySelectorAll('label.model')).map((label) => label.textContent?.trim()),
    ).toEqual(['Acesso completo', 'Só controlar a TV', 'Só o Treino', 'Personalizado']);
    expect(Array.from(el.querySelectorAll('legend')).map((l) => l.textContent?.trim())).toEqual([
      'Modelos Prontos',
      'TV',
      'Ar',
      'Aspirador',
      'Treino',
      'Compras',
      'PC',
    ]);
    expect(options().map((o) => o.text)).toEqual([
      'Ver a TV',
      'Usar o controle e o teclado',
      'Desligar a TV',
      'Abrir apps e atualizar a lista',
      'Editar e reordenar atalhos',
      'Usar o Ar',
      'Usar o Aspirador',
      'Usar o Treino',
      'Usar as Compras',
      'Controlar o PC',
      'Ver a tela do PC',
      'Trocar arquivos com o PC',
    ]);
  });

  it('groups with fieldset and legend, and every switch is a real labelled switch', async () => {
    const { el } = await render();
    expect(el.querySelectorAll('fieldset')).toHaveLength(7);
    const switches = el.querySelectorAll<HTMLInputElement>('input[role="switch"]');
    expect(switches).toHaveLength(12);
    for (const input of Array.from(switches)) {
      expect(input.type).toBe('checkbox');
      expect(input.closest('label')?.textContent?.trim().length).toBeGreaterThan(0);
    }
    expect(el.querySelectorAll('input[type="radio"]')).toHaveLength(4);
  });

  it('shows the switches the list has turned on, and the model it matches', async () => {
    const { option, chosenModel } = await render();
    expect(option('Ver a TV').checked).toBe(true);
    expect(option('Desligar a TV').checked).toBe(true);
    expect(option('Editar e reordenar atalhos').checked).toBe(false);
    expect(option('Usar o Treino').checked).toBe(false);
    expect(chosenModel()).toEqual(['Só controlar a TV']);
  });

  it('the PC control is a module of its own: turning it on needs nothing else, and it keeps the others', async () => {
    const { flip, option, list } = await render(['module:training']);
    expect(option('Controlar o PC').checked).toBe(false);
    await flip('Controlar o PC');
    expect(option('Controlar o PC').checked).toBe(true);
    expect(list()).toEqual(['module:training', 'module:pc']);
    await flip('Controlar o PC');
    expect(list()).toEqual(['module:training']);
  });

  it('seeing the PC screen turns on the PC control, and turning the control off turns the screen off', async () => {
    const { flip, option, list } = await render(['module:training']);
    expect(option('Ver a tela do PC').checked).toBe(false);
    await flip('Ver a tela do PC');
    expect(option('Controlar o PC').checked).toBe(true);
    expect(list()).toEqual(['module:training', 'module:pc', 'pc:screen']);
    await flip('Controlar o PC');
    expect(option('Ver a tela do PC').checked).toBe(false);
    expect(list()).toEqual(['module:training']);
  });

  it('exchanging files turns on the PC control and stays apart from the screen, in both directions', async () => {
    const { flip, option, list } = await render(['module:training']);
    expect(option('Trocar arquivos com o PC').checked).toBe(false);
    await flip('Trocar arquivos com o PC');
    expect(option('Controlar o PC').checked).toBe(true);
    expect(option('Ver a tela do PC').checked).toBe(false);
    expect(list()).toEqual(['module:training', 'module:pc', 'pc:files']);
    await flip('Trocar arquivos com o PC');
    expect(list()).toEqual(['module:training', 'module:pc']);
    await flip('Trocar arquivos com o PC');
    await flip('Controlar o PC');
    expect(option('Trocar arquivos com o PC').checked).toBe(false);
    expect(list()).toEqual(['module:training']);
  });

  it('says that the files are those of the own PC, with each device approved on it', async () => {
    const { option } = await render();
    const hint = option('Trocar arquivos com o PC')
      .closest('label')
      ?.querySelector('.option-sub')
      ?.textContent?.replace(/\s+/g, ' ')
      .trim();
    expect(hint).toBe(
      'Os arquivos do PC que a própria pessoa conectou. Cada aparelho é aprovado no PC.',
    );
  });

  it('grants the Shopping module on its own, in the order the API keeps', async () => {
    const { flip, option, list } = await render(['module:training', 'module:pc']);
    expect(option('Usar as Compras').checked).toBe(false);
    await flip('Usar as Compras');
    expect(list()).toEqual(['module:training', 'module:shopping', 'module:pc']);
    await flip('Usar o Treino');
    await flip('Controlar o PC');
    expect(list()).toEqual(['module:shopping']);
  });

  it('turning on a TV action turns on "see the TV" first', async () => {
    const { flip, option, list } = await render(['module:training']);
    expect(option('Ver a TV').checked).toBe(false);
    await flip('Editar e reordenar atalhos');
    expect(option('Ver a TV').checked).toBe(true);
    expect(option('Editar e reordenar atalhos').checked).toBe(true);
    expect(list()).toEqual(['module:tv', 'tv:edit-shortcuts', 'module:training']);
  });

  it('turning off "see the TV" turns off every TV action and keeps the Training', async () => {
    const { flip, option, list } = await render([...TV_CONTROL_ONLY, 'module:training']);
    await flip('Ver a TV');
    for (const text of ['Ver a TV', 'Usar o controle e o teclado', 'Desligar a TV']) {
      expect(option(text).checked).toBe(false);
    }
    expect(option('Usar o Treino').checked).toBe(true);
    expect(list()).toEqual(['module:training']);
  });

  it('never refuses a flip: the DOM and the list never disagree, even turning everything off', async () => {
    const { flip, options, list } = await render(['module:training']);
    await flip('Usar o Treino');
    expect(list()).toEqual([]);
    expect(options().every((o) => !o.input.checked)).toBe(true);
    await flip('Usar o Treino');
    expect(list()).toEqual(['module:training']);
    expect(
      options()
        .filter((o) => o.input.checked)
        .map((o) => o.text),
    ).toEqual(['Usar o Treino']);
  });

  it('choosing a model replaces what was chosen and moves the switches', async () => {
    const { pick, option, list, chosenModel } = await render();
    await pick('Só o Treino');
    expect(list()).toEqual([...TRAINING_ONLY]);
    expect(option('Usar o Treino').checked).toBe(true);
    expect(option('Ver a TV').checked).toBe(false);
    expect(chosenModel()).toEqual(['Só o Treino']);
    await pick('Só controlar a TV');
    expect(list()).toEqual([...TV_CONTROL_ONLY]);
    expect(option('Usar o Treino').checked).toBe(false);
    expect(chosenModel()).toEqual(['Só controlar a TV']);
  });

  it('"Personalizado" keeps the list and stays selected until a switch moves', async () => {
    const { pick, flip, list, chosenModel } = await render();
    await pick('Personalizado');
    expect(list()).toEqual([...TV_CONTROL_ONLY]);
    expect(chosenModel()).toEqual(['Personalizado']);
    await flip('Editar e reordenar atalhos');
    expect(chosenModel()).toEqual(['Personalizado']);
    // Voltando a bater com um modelo, ele é o que aparece.
    await flip('Editar e reordenar atalhos');
    expect(chosenModel()).toEqual(['Só controlar a TV']);
  });

  describe('Ar and Aspirador', () => {
    it('offers Ar and Aspirador switched off for a person', async () => {
      const { option } = await render(COMPLETE_ACCESS);
      expect(option('Usar o Ar').checked).toBe(false);
      expect(option('Usar o Aspirador').checked).toBe(false);
      const hint = (text: string) =>
        option(text)
          .closest('label')
          ?.querySelector('.option-sub')
          ?.textContent?.replace(/\s+/g, ' ')
          .trim();
      expect(hint('Usar o Ar')).toBe(
        'A pessoa conecta a própria conta LG ThinQ. Desligar apaga o token dela.',
      );
      expect(hint('Usar o Aspirador')).toBe(
        'A pessoa conecta o próprio robô, pelo app no Android.',
      );
    });

    it('"complete" keeps the two as they were; "only TV" and "only Treino" turn them off', async () => {
      const { flip, pick, option, list, chosenModel } = await render(['module:training']);
      await flip('Usar o Ar');
      expect(chosenModel()).toEqual(['Personalizado']);
      await pick('Acesso completo');
      expect(list()).toEqual([...COMPLETE_ACCESS, 'module:climate']);
      expect(option('Usar o Aspirador').checked).toBe(false);
      expect(chosenModel()).toEqual(['Acesso completo']);
      await pick('Só controlar a TV');
      expect(list()).toEqual([...TV_CONTROL_ONLY]);
      await flip('Usar o Aspirador');
      await pick('Só o Treino');
      expect(list()).toEqual([...TRAINING_ONLY]);
    });

    it('an administrator without the module cannot turn it on', async () => {
      const { option, el } = await render(['module:training'], ['module:training']);
      for (const text of ['Usar o Ar', 'Usar o Aspirador']) {
        expect(option(text).disabled).toBe(true);
        const reason = option(text).getAttribute('aria-describedby');
        expect(el.querySelector(`#${reason}`)?.textContent).toContain('você não pode liberar');
      }
    });

    it('an administrator lacking only Ar sees the reason', async () => {
      const { option, el, model } = await render(
        ['module:training'],
        [...COMPLETE_ACCESS, 'module:vacuum'],
      );
      expect(option('Usar o Ar').disabled).toBe(true);
      expect(option('Usar o Aspirador').disabled).toBe(false);
      const reason = option('Usar o Ar').getAttribute('aria-describedby');
      expect(el.querySelector(`#${reason}`)?.textContent).toContain('você não pode liberar');
      // The complete model does not carry the two, so it still fits.
      expect(model('Acesso completo').querySelector('input')!.disabled).toBe(false);
    });

    it('shows no reason to who may give everything on the screen', async () => {
      const all = [...COMPLETE_ACCESS, 'module:climate', 'module:vacuum'];
      const { el, options } = await render(['module:training'], all);
      expect(el.querySelector('p.hint')).toBeNull();
      expect(options().every(({ input }) => !input.disabled)).toBe(true);
    });
  });

  it('moving a switch away from a model makes it custom', async () => {
    const { flip, chosenModel } = await render();
    await flip('Desligar a TV');
    expect(chosenModel()).toEqual(['Personalizado']);
  });

  it('keeps a permission the screen cannot name when other switches move', async () => {
    const { flip, list } = await render([...TV_CONTROL_ONLY, 'module:audit']);
    await flip('Usar o Treino');
    expect(list()).toEqual([...TV_CONTROL_ONLY, 'module:training', 'module:audit']);
  });
});
