import { TestBed } from '@angular/core/testing';
import { type PhoneTv, PhoneTvs } from '../data/transport/phone-tvs';
import { AddFoundTv, PHONE_PC } from '../data/tv-add-api';
import { makeTv } from '../tv-test-kit';
import { TvAddFlowState } from '../data/tv-add-flow';
import {
  SAMSUNG,
  OTHER,
  ANDROID,
  api,
  store,
  fixture,
  root,
  settle,
  button,
  title,
  screen,
  cards,
  names,
  who,
  way,
  openWays,
  resetTvAddFlow,
  mount,
} from './tv-add-flow-test-kit';

describe('TvAddFlow', () => {
  beforeEach(resetTvAddFlow);

  it('opens already searching, with nothing to tap first, and lists the TVs', async () => {
    let answer!: (value: unknown) => void;
    api.scan.mockReturnValue(new Promise((done) => (answer = done)));
    await mount();
    expect(title()).toBe('Procurando TVs');
    expect(screen()).toBe('1');
    expect(api.scan).toHaveBeenCalledExactlyOnceWith('pc-casa');
    expect(root.querySelector('[role="status"]')?.textContent).toContain(
      'pc-de-casa-2 está procurando',
    );
    expect(root.querySelector('button.back')).toBeNull();
    expect(cards()).toHaveLength(0);

    answer({ status: 'ok', items: [SAMSUNG, OTHER] });
    await settle();
    expect(title()).toBe('Toque na sua TV');
    expect(screen()).toBe('1');
    expect(names()).toEqual(['Samsung UN50', 'TCL S65']);
    expect(cards().map((card) => card.disabled)).toEqual([false, false]);
  });

  it('keeps the drawing out of the screen reader', async () => {
    await mount();
    expect(root.querySelector('app-tv-add-scene')?.getAttribute('aria-hidden')).toBe('true');
  });

  it('offers to read the PCs again when the list fails', async () => {
    api.pcs.mockRejectedValueOnce(new Error('offline'));
    await mount();
    expect(title()).toBe('Não deu para procurar');
    expect(api.scan).not.toHaveBeenCalled();
    button('Tentar de novo')?.click();
    await settle();
    expect(api.pcs).toHaveBeenCalledTimes(2);
    expect(title()).toBe('Toque na sua TV');
  });

  it('keeps the focus in the step when the PC list is read again', async () => {
    api.pcs.mockRejectedValueOnce(new Error('offline'));
    await mount();
    document.body.appendChild(root);
    api.pcs.mockReturnValueOnce(new Promise(() => undefined));
    const retry = button('Tentar de novo')!;
    retry.focus();
    retry.click();
    await settle();
    await new Promise((done) => setTimeout(done, 0));
    expect(root.contains(document.activeElement)).toBe(true);
    root.remove();
  });

  it.each([
    ['a PC', 'agente-casa'],
    ['this phone', PHONE_PC],
  ])('says in one sentence that every TV is connected, searching by %s', async (_, slug) => {
    api.pcs.mockResolvedValue([{ slug, name: 'aparelho', online: true }]);
    const paired = { status: { needsPairing: false } } as PhoneTv;
    const opening = mount([{ ...SAMSUNG, kind: 'roku' }]);
    if (slug === PHONE_PC) vi.spyOn(TestBed.inject(PhoneTvs), 'find').mockReturnValue(paired);
    await opening;
    const view = root.querySelector('.view')!;
    expect(title()).toBe('Tudo conectado');
    expect(view.querySelector('p')?.textContent?.trim()).toBe(
      'As TVs desta rede já estão no UniOver.',
    );
    expect([...view.querySelectorAll('button')].map((item) => item.textContent?.trim())).toEqual([
      'Procurar de novo',
      'Fechar',
    ]);
    button('Procurar de novo')?.click();
    await settle();
    expect(api.scan).toHaveBeenCalledTimes(2);
    let dismissed = 0;
    fixture.componentInstance.dismissed.subscribe(() => dismissed++);
    button('Fechar')?.click();
    expect(dismissed).toBe(1);
  });

  it('tells apart two found TVs with the same name', async () => {
    const plain = (id: string): AddFoundTv => ({
      id,
      kind: 'android',
      name: null,
      controlled: false,
    });
    await mount([plain('b'), plain('a')]);
    expect(names()).toEqual(['Android TV 2', 'Android TV 1']);
  });

  describe('with many TVs', () => {
    const many = (count: number): AddFoundTv[] =>
      Array.from({ length: count }, (_, at) => ({
        id: `m${at + 1}`,
        kind: 'roku',
        name: `Aparelho ${at + 1}`,
        controlled: false,
      }));
    const list = () => root.querySelector<HTMLElement>('ul[aria-label="TVs encontradas"]');
    const rows = () => [...root.querySelectorAll<HTMLButtonElement>('app-tv-found-list li button')];
    const lines = () =>
      rows().map((row) =>
        [...row.querySelectorAll('.ui-row-text > *')].map((line) => line.textContent?.trim()),
      );
    const firstLines = () => lines().map(([name]) => name);
    const field = () => root.querySelector<HTMLInputElement>('input[type="search"]');
    const type = async (value: string) => {
      field()!.value = value;
      field()!.dispatchEvent(new Event('input'));
      await settle();
    };
    /** The search is still open and shows one more TV. */
    const arrive = async (change: (list: AddFoundTv[]) => AddFoundTv[]) => {
      fixture.componentRef.injector.get(TvAddFlowState).found.update(change);
      await settle();
      await fixture.whenStable();
    };
    const attach = () => {
      document.body.appendChild(root);
      onTestFinished(() => root.remove());
    };

    it.each([1, 2])('keeps the cards with %i', async (count) => {
      await mount(many(count));
      expect(cards()).toHaveLength(count);
      expect(rows()).toHaveLength(0);
      expect(field()).toBeNull();
    });

    it.each([
      [3, false],
      [8, false],
      [9, true],
      [20, true],
    ])('shows %i in a named list, with a field to filter: %s', async (count, filters) => {
      await mount(many(count));
      expect(title()).toBe('Toque na sua TV');
      expect(cards()).toHaveLength(0);
      expect(list()).not.toBeNull();
      expect(firstLines()).toEqual(many(count).map((tv) => tv.name));
      expect(field() !== null).toBe(filters);
    });

    it('says the kind of a TV below a name that does not say it', async () => {
      await mount([SAMSUNG, OTHER, { ...OTHER, id: 'n9', kind: 'roku', name: 'Roku do quarto' }]);
      expect(lines()).toEqual([['Samsung UN50'], ['TCL S65', 'Android TV'], ['Roku do quarto']]);
    });

    it('tells apart two TVs with the same name', async () => {
      await mount([
        { ...OTHER, id: 'b', name: 'Sala' },
        { ...OTHER, id: 'a', name: 'Sala', kind: 'samsung' },
        OTHER,
      ]);
      expect(lines().slice(0, 2)).toEqual([
        ['Sala 2', 'Android TV'],
        ['Sala 1', 'Samsung'],
      ]);
    });

    it('chooses the TV of the row, which grows from its drawing', async () => {
      await mount([SAMSUNG, OTHER, ANDROID]);
      rows()[1].click();
      await settle();
      expect(title()).toBe('Trocar de TV?');
      expect(rows()).toHaveLength(0);
      button('Trocar')!.click();
      await settle();
      expect(api.select).toHaveBeenCalledWith('pc-casa', 'n2');
      const big = root.querySelector<HTMLElement>('.tv.big');
      expect(big?.style.getPropertyValue('--from')).toMatch(/^translate\(.*\) scale\(/);
    });

    it('puts a late TV at the end, whatever its place in the answer', async () => {
      await mount(many(3));
      const [first] = rows();
      const late = { ...many(1)[0], id: 'late', name: 'Atrasada' };
      await arrive((found) => [late, ...[...found].reverse()]);
      expect(firstLines()).toEqual(['Aparelho 1', 'Aparelho 2', 'Aparelho 3', 'Atrasada']);
      expect(rows()[0]).toBe(first);
    });

    it('goes from the cards to the list with the focus on the same TV', async () => {
      await mount(many(2));
      attach();
      cards()[1].focus();
      const [, , third] = many(3);
      await arrive((found) => [third, ...found]);
      expect(firstLines()).toEqual(['Aparelho 1', 'Aparelho 2', 'Aparelho 3']);
      expect(document.activeElement).toBe(rows()[1]);
    });

    it('starts a new search in the order of its answer', async () => {
      await mount(many(3));
      let answer!: (value: unknown) => void;
      api.scan.mockReturnValue(new Promise((done) => (answer = done)));
      await openWays();
      root.querySelector<HTMLButtonElement>('[role="menuitem"]')!.click();
      await settle();
      expect(title()).toBe('Procurando TVs');
      answer({ status: 'ok', items: many(4).reverse() });
      await settle();
      expect(firstLines()[0]).toBe('Aparelho 4');
    });

    it('filters by name with no request, whatever the accents and capitals', async () => {
      await mount([...many(9), { ...OTHER, name: 'Televisão do Sótão' }]);
      await type('SOTAO');
      expect(firstLines()).toEqual(['Televisão do Sótão']);
      await type('televisão');
      expect(firstLines()).toEqual(['Televisão do Sótão']);
      expect(api.scan).toHaveBeenCalledTimes(1);
    });

    it('says when no name matches, and clears the field with one button', async () => {
      await mount(many(9));
      attach();
      await type('varanda');
      expect(rows()).toHaveLength(0);
      expect(root.querySelector('app-tv-found-list [aria-live]')?.textContent?.trim()).toBe(
        'Nenhuma TV com esse nome.',
      );
      button('Limpar')!.click();
      await settle();
      expect(field()!.value).toBe('');
      expect(rows()).toHaveLength(9);
      expect(document.activeElement).toBe(field());
    });
  });

  it('explains a scan that did not work and offers to scan again', async () => {
    api.scan.mockResolvedValue({ status: 'offline', items: [] });
    await mount();
    expect(title()).toBe('O PC não respondeu');
    api.scan.mockResolvedValue({ status: 'ok', items: [SAMSUNG] });
    button('Procurar de novo')?.click();
    await settle();
    expect(title()).toBe('Toque na sua TV');
  });

  it('searches by the PC of the TV it was opened for, not by the best way', async () => {
    store.tvs.set([makeTv('casa', { isDefault: true, agentSlug: 'agente-casa' })]);
    await mount([OTHER], undefined, 'casa');
    expect(api.scan).toHaveBeenCalledExactlyOnceWith('agente-casa');
  });

  it('reads the TVs first when they are not known yet, to find the PC of that TV', async () => {
    store.tvs.set(null);
    store.refreshTvs.mockImplementation(async () => {
      store.tvs.set([makeTv('casa', { agentSlug: 'agente-casa' })]);
    });
    await mount([OTHER], undefined, 'casa');
    expect(api.scan).toHaveBeenCalledExactlyOnceWith('agente-casa');
  });

  it('reads the PCs again when none is on, without leaving the flow', async () => {
    api.pcs.mockResolvedValueOnce([{ slug: 'pc-casa', name: 'pc-de-casa-2', online: false }]);
    await mount();
    expect(title()).toBe('Ligue um PC da casa');
    expect(api.scan).not.toHaveBeenCalled();
    button('Procurar de novo')?.click();
    await settle();
    expect(api.pcs).toHaveBeenCalledTimes(2);
    expect(title()).toBe('Toque na sua TV');
  });

  it('says the PC did not answer the scan in time and offers to scan again', async () => {
    await mount();
    fixture.componentRef.setInput('stepWaitMs', 10);
    fixture.detectChanges();
    api.scan.mockReturnValueOnce(new Promise(() => undefined));
    await openWays();
    way('pc-de-casa-2').click();
    await vi.waitFor(async () => {
      await settle();
      expect(title()).toBe('O PC não respondeu');
    });
    button('Procurar de novo')?.click();
    await settle();
    expect(title()).toBe('Toque na sua TV');
  });

  it('moves the focus to the title of each new step, not on the first one', async () => {
    let answer!: (value: unknown) => void;
    api.scan.mockReturnValue(new Promise((done) => (answer = done)));
    await mount();
    document.body.appendChild(root);
    try {
      await fixture.whenStable();
      expect(document.activeElement?.classList.contains('step-title')).toBe(false);
      answer({ status: 'ok', items: [SAMSUNG] });
      await settle();
      await fixture.whenStable();
      expect(document.activeElement?.textContent?.trim()).toBe('Toque na sua TV');
    } finally {
      root.remove();
    }
  });

  it('says when no compatible TV answered, and searches by another PC', async () => {
    await mount([]);
    expect(title()).toBe('Nenhuma TV encontrada');
    expect(cards()).toHaveLength(0);
    expect(button('Procurar de novo')).toBeDefined();
    await openWays();
    way('pc-da-sala').click();
    await settle();
    expect(api.scan).toHaveBeenLastCalledWith('agente-casa');
  });

  it.each([
    ['unsupported', 'O PC precisa de atualização'],
    ['busy', 'O PC já está procurando'],
    ['failed', 'A procura falhou'],
  ])('explains a %s scan in the title, with what to do', async (status, message) => {
    api.scan.mockResolvedValue({ status, items: [] });
    await mount();
    expect(title()).toBe(message);
    expect(root.querySelector('[role="alert"]')?.textContent?.trim()).toMatch(/^.+\.$/);
  });

  it('shows the search while the PCs are read', async () => {
    api.pcs.mockReturnValue(new Promise(() => undefined));
    await mount();
    expect(title()).toBe('Procurando TVs');
    expect(root.querySelector('.view')?.getAttribute('aria-busy')).toBe('true');
    expect(who()).toBeNull();
  });
});
