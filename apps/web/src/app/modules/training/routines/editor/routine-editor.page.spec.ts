import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { OfflineQueue } from '../../../../core/offline-queue/offline-queue';
import { UnsavedWork } from '../../../../core/pwa/unsaved-work';
import { CatalogRepository } from '../../data/catalog/catalog-repository';
import { RoutineRepository } from '../../data/routines/routine-repository';
import { catalog, eventually, item, saveRoutine, setupScreen } from '../../shell/screen-test-kit';
import { RoutineEditorPage } from './routine-editor.page';

describe('RoutineEditorPage', () => {
  async function open(url: string, seed = true, beforeOpen?: () => void) {
    const kit = await setupScreen([
      { path: 'treino/rotinas/nova', component: RoutineEditorPage },
      { path: 'treino/rotinas/:id', component: RoutineEditorPage },
      { path: '**', children: [] },
    ]);
    await kit.trainingDb.exercises.bulkPut(catalog());
    let routineId = '';
    if (seed) {
      const routine = await saveRoutine('Treino A', [
        item('i1', 'supino-reto', 0, { targetSets: 4, repMin: 6, repMax: 10, restSeconds: 120 }),
        item('i2', 'supino-inclinado', 1),
        item('i3', 'agachamento', 2),
      ]);
      routineId = routine.id;
    }
    beforeOpen?.();
    const harness = await kit.harness();
    await harness.navigateByUrl(url.replace(':id', routineId), RoutineEditorPage);
    const el = harness.routeNativeElement as HTMLElement;
    return { ...kit, routineId, fixture: harness.fixture, el, router: TestBed.inject(Router) };
  }

  const text = (el: HTMLElement) => el.textContent?.replace(/\s+/g, ' ') ?? '';
  const names = (el: HTMLElement) =>
    Array.from(el.querySelectorAll('.items .item .name')).map((node) => node.textContent?.trim());
  const entry = (el: HTMLElement, index: number) =>
    el.querySelectorAll<HTMLElement>('.items .entry')[index];
  const byLabel = (el: HTMLElement, label: string) =>
    el.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!;
  const button = (el: HTMLElement, label: string) =>
    Array.from(el.querySelectorAll<HTMLButtonElement>('button')).find(
      (node) => node.textContent?.trim() === label,
    )!;
  /** A rotina abriu e os nomes dos exercícios já vieram do banco (antes disso as linhas trazem um nome provisório). */
  const loaded = (fixture: { detectChanges(): void }, el: HTMLElement) =>
    eventually(fixture, () =>
      expect(names(el)).toEqual([
        'Supino reto com barra',
        'Supino inclinado com halteres',
        'Agachamento livre',
      ]),
    );
  /** Abre os ajustes do exercício, onde moram Subir e Descer. */
  const openItem = (fixture: { detectChanges(): void }, el: HTMLElement, index: number) => {
    entry(el, index).querySelector<HTMLButtonElement>('.summary')!.click();
    fixture.detectChanges();
  };
  const setName = (el: HTMLElement, value: string) => {
    const input = el.querySelector<HTMLInputElement>('#routine-name')!;
    input.value = value;
    input.dispatchEvent(new Event('input'));
  };

  it('opens a routine: name, exercises in order, each with its goal in one line', async () => {
    const { fixture, el } = await open('/treino/rotinas/:id');
    await loaded(fixture, el);
    expect(el.querySelector('h2')?.textContent).toContain('Editar Rotina');
    expect(el.querySelector<HTMLInputElement>('#routine-name')!.value).toBe('Treino A');
    expect(names(el)).toEqual([
      'Supino reto com barra',
      'Supino inclinado com halteres',
      'Agachamento livre',
    ]);
    expect(entry(el, 0).querySelector('.meta')?.textContent).toBe('4 séries · 6–10 reps · 120 s');
    expect(entry(el, 1).querySelector('.meta')?.textContent).toBe('3 séries · 8–12 reps · 90 s');
  });

  it('does not show the tab-less editor with a missing routine, and says so', async () => {
    const { fixture, el } = await open('/treino/rotinas/nao-existe', false);
    await eventually(fixture, () => expect(text(el)).toContain('Esta rotina não existe mais'));
    expect(el.querySelector('form')).toBeNull();
  });

  const showsReadError = (fixture: { detectChanges(): void }, el: HTMLElement) =>
    eventually(fixture, () => {
      expect(el.querySelector('[role="alert"]')?.textContent).toContain(
        'Não foi possível abrir a rotina neste aparelho.',
      );
      expect(el.querySelector('form')).toBeNull();
    });

  it('shows an error when the routine could not be read, and opens it on a new try', async () => {
    const { fixture, el } = await open('/treino/rotinas/:id', true, () =>
      vi
        .spyOn(TestBed.inject(RoutineRepository), 'get')
        .mockRejectedValueOnce(new Error('synthetic')),
    );
    await showsReadError(fixture, el);

    button(el, 'Tentar de Novo').click();

    await loaded(fixture, el);
    expect(el.querySelector('[role="alert"]')).toBeNull();
    expect(button(el, 'Salvar Rotina').disabled).toBe(true);
  });

  it.each([
    ['routines', () => vi.spyOn(TestBed.inject(RoutineRepository), 'listAll')],
    ['chosen exercise', () => vi.spyOn(TestBed.inject(CatalogRepository), 'get')],
  ] as const)(
    'shows an error when the %s of a new routine could not be read, and starts it on a new try',
    async (_, read) => {
      const { fixture, el } = await open('/treino/rotinas/nova?exercicio=prancha', true, () =>
        read().mockRejectedValueOnce(new Error('synthetic')),
      );
      await showsReadError(fixture, el);

      button(el, 'Tentar de Novo').click();

      await eventually(fixture, () => expect(names(el)).toEqual(['Prancha isométrica']));
      expect(el.querySelector<HTMLInputElement>('#routine-name')!.value).toBe('Treino B');
      expect(el.querySelector('[role="alert"]')).toBeNull();
    },
  );

  describe('order', () => {
    it('has Subir and Descer in every open exercise, off at the ends, each named after the exercise', async () => {
      const { fixture, el } = await open('/treino/rotinas/:id');
      await loaded(fixture, el);
      openItem(fixture, el, 0);
      expect(byLabel(el, 'Subir Supino reto com barra').disabled).toBe(true);
      expect(byLabel(el, 'Descer Supino reto com barra').disabled).toBe(false);
      openItem(fixture, el, 2);
      expect(byLabel(el, 'Descer Agachamento livre').disabled).toBe(true);
    });

    it('moves an exercise up and down by the buttons', async () => {
      const { fixture, el } = await open('/treino/rotinas/:id');
      await loaded(fixture, el);
      openItem(fixture, el, 2);
      byLabel(el, 'Subir Agachamento livre').click();
      fixture.detectChanges();
      expect(names(el)).toEqual([
        'Supino reto com barra',
        'Agachamento livre',
        'Supino inclinado com halteres',
      ]);
      openItem(fixture, el, 0);
      byLabel(el, 'Descer Supino reto com barra').click();
      fixture.detectChanges();
      expect(names(el)).toEqual([
        'Agachamento livre',
        'Supino reto com barra',
        'Supino inclinado com halteres',
      ]);
    });

    it.each([
      ['slides both rows to their new places', false, ['i3', 'i2']],
      ['moves them dry with reduced motion', true, []],
    ])('%s when the arrows change the order', async (_, reduced, moved) => {
      vi.stubGlobal('matchMedia', () => ({ matches: reduced }) as MediaQueryList);
      const slid: string[] = [];
      Element.prototype.animate = function (this: HTMLElement) {
        slid.push(this.dataset['id']!);
        return {} as Animation;
      };
      // jsdom has no layout: each row sits where its order puts it.
      const box = vi
        .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
        .mockImplementation(function (this: HTMLElement) {
          const rows = [...document.querySelectorAll('.items .entry')];
          return { top: Math.max(0, rows.indexOf(this)) * 50 } as DOMRect;
        });
      try {
        const { fixture, el } = await open('/treino/rotinas/:id');
        await loaded(fixture, el);
        document.body.append(el);
        openItem(fixture, el, 2);
        byLabel(el, 'Subir Agachamento livre').click();
        fixture.detectChanges();
        expect(slid).toEqual(moved);
        el.remove();
      } finally {
        box.mockRestore();
        Reflect.deleteProperty(Element.prototype, 'animate');
        vi.unstubAllGlobals();
      }
    });

    it('draws a handle on each row for the drag, hidden from the screen reader', async () => {
      const { fixture, el } = await open('/treino/rotinas/:id');
      await loaded(fixture, el);
      const grips = Array.from(el.querySelectorAll('.grip'));
      expect(grips).toHaveLength(3);
      expect(grips.every((grip) => grip.getAttribute('aria-hidden') === 'true')).toBe(true);
    });

    it('ends an upward drag released away from the handle, or with its capture lost', async () => {
      const { fixture, el } = await open('/treino/rotinas/:id');
      await loaded(fixture, el);
      const list = el.querySelector<HTMLElement>('ul.items')!;
      let over = 0;
      (el.ownerDocument as { elementFromPoint?: unknown }).elementFromPoint = () => entry(el, over);
      // O jsdom não captura ponteiro: a lista só registra o pedido.
      let captures = 0;
      list.setPointerCapture = () => void captures++;
      const send = (target: Element, type: string) => {
        target.dispatchEvent(
          Object.assign(new MouseEvent(type, { bubbles: true }), { pointerId: 1 }),
        );
        fixture.detectChanges();
      };
      const active = () => el.querySelector('.item.dragging') !== null;
      for (const end of ['pointerup', 'lostpointercapture']) {
        const grip = entry(el, 1).querySelector('.grip')!;
        const dragged = names(el)[1];
        over = 0;
        send(grip, 'pointerdown');
        send(grip, 'pointermove');
        expect(names(el)[0]).toBe(dragged);
        send(list, end);
        expect(active()).toBe(false);
        over = 1;
        send(list, 'pointermove');
        expect(names(el)[0]).toBe(dragged);
      }
      expect(captures).toBe(2);
    });
  });

  describe('the goal of an exercise', () => {
    async function openFirst() {
      const kit = await open('/treino/rotinas/:id');
      await loaded(kit.fixture, kit.el);
      entry(kit.el, 0).querySelector<HTMLButtonElement>('.summary')!.click();
      kit.fixture.detectChanges();
      return kit;
    }

    it('opens the settings of one exercise at a time', async () => {
      const { fixture, el } = await openFirst();
      expect(el.querySelectorAll('.panel')).toHaveLength(1);
      expect(entry(el, 0).querySelector('.summary')?.getAttribute('aria-expanded')).toBe('true');
      entry(el, 1).querySelector<HTMLButtonElement>('.summary')!.click();
      fixture.detectChanges();
      expect(el.querySelectorAll('.panel')).toHaveLength(1);
      expect(entry(el, 1).querySelector('.panel')).not.toBeNull();
    });

    it('steps sets and repetitions by one and the rest by 15 s, and the summary follows', async () => {
      const { fixture, el } = await openFirst();
      byLabel(el, 'Aumentar séries').click();
      byLabel(el, 'Aumentar descanso').click();
      byLabel(el, 'Diminuir repetições mínimas').click();
      fixture.detectChanges();
      expect(entry(el, 0).querySelector('.meta')?.textContent).toBe('5 séries · 5–10 reps · 135 s');
    });

    it('joins an exercise with the next in a superset, and the last one cannot', async () => {
      const { fixture, el } = await openFirst();
      const toggle = entry(el, 0).querySelector<HTMLInputElement>('input[role="switch"]')!;
      expect(toggle.disabled).toBe(false);
      toggle.click();
      fixture.detectChanges();
      expect(entry(el, 0).querySelector('.link-note')?.textContent).toContain(
        'sem descanso entre o par',
      );
      entry(el, 2).querySelector<HTMLButtonElement>('.summary')!.click();
      fixture.detectChanges();
      expect(entry(el, 2).querySelector<HTMLInputElement>('input[role="switch"]')!.disabled).toBe(
        true,
      );
    });

    it('removes an exercise only after the confirmation', async () => {
      const { fixture, el } = await openFirst();
      button(el, 'Remover da Rotina').click();
      fixture.detectChanges();
      expect(text(el)).toContain('Remover este exercício da rotina?');
      expect(names(el)).toHaveLength(3);
      button(el, 'Manter').click();
      fixture.detectChanges();
      expect(el.querySelector('.panel .confirm')).toBeNull();
      button(el, 'Remover da Rotina').click();
      fixture.detectChanges();
      button(el, 'Remover').click();
      fixture.detectChanges();
      expect(names(el)).toEqual(['Supino inclinado com halteres', 'Agachamento livre']);
    });
  });

  describe('adding an exercise', () => {
    it('opens the catalog list in a sheet and adds the chosen one with 3 sets of 8 to 12 repetitions', async () => {
      const { fixture, el } = await open('/treino/rotinas/:id');
      await loaded(fixture, el);
      button(el, 'Adicionar Exercício').click();
      await eventually(fixture, () => expect(el.querySelector('dialog .ui-row')).not.toBeNull());
      const search = el.querySelector<HTMLInputElement>('dialog input[type="search"]')!;
      search.value = 'elevacao';
      search.dispatchEvent(new Event('input'));
      await eventually(fixture, () =>
        expect(el.querySelectorAll('dialog .ui-row')).toHaveLength(1),
      );
      el.querySelector<HTMLButtonElement>('dialog .ui-row')!.click();
      await eventually(fixture, () => expect(names(el)).toHaveLength(4));
      expect(names(el)[3]).toBe('Elevação lateral');
      expect(entry(el, 3).querySelector('.meta')?.textContent).toBe('3 séries · 8–12 reps · 90 s');
      expect(el.querySelector('dialog')).toBeNull();
    });
  });

  describe('saving', () => {
    it('saves the order and the goals, queues one write, and goes back to the list', async () => {
      const { fixture, el, router, routineId } = await open('/treino/rotinas/:id');
      await loaded(fixture, el);
      const before = (await TestBed.inject(OfflineQueue).items()).length;
      openItem(fixture, el, 2);
      byLabel(el, 'Subir Agachamento livre').click();
      setName(el, 'Treino A · Pernas');
      fixture.detectChanges();
      button(el, 'Salvar Rotina').click();
      await vi.waitFor(() => expect(router.url).toBe('/treino/rotinas'), { timeout: 3000 });
      const saved = (await TestBed.inject(RoutineRepository).get(routineId))!;
      expect(saved.name).toBe('Treino A · Pernas');
      expect(saved.items.map((entryItem) => entryItem.exerciseId)).toEqual([
        'supino-reto',
        'agachamento',
        'supino-inclinado',
      ]);
      expect(await TestBed.inject(OfflineQueue).items()).toHaveLength(before + 1);
    });

    it('asks for a name', async () => {
      const { fixture, el, routineId } = await open('/treino/rotinas/:id');
      await loaded(fixture, el);
      setName(el, '   ');
      fixture.detectChanges();
      // Desligado, mas o aviso já diz o que falta.
      expect(button(el, 'Salvar Rotina').disabled).toBe(true);
      await eventually(fixture, () => expect(text(el)).toContain('Dê um nome à rotina.'));
      expect(el.querySelector('#routine-name')?.getAttribute('aria-invalid')).toBe('true');
      expect((await TestBed.inject(RoutineRepository).get(routineId))?.name).toBe('Treino A');
    });

    it('shows the error on the exercise whose minimum repetitions pass the maximum, and does not save', async () => {
      const { fixture, el, routineId } = await open('/treino/rotinas/:id');
      await loaded(fixture, el);
      entry(el, 1).querySelector<HTMLButtonElement>('.summary')!.click();
      fixture.detectChanges();
      for (let n = 0; n < 6; n++) {
        byLabel(el, 'Aumentar repetições mínimas').click();
        fixture.detectChanges();
      }
      expect(button(el, 'Salvar Rotina').disabled).toBe(true);
      await eventually(fixture, () =>
        expect(text(el)).toContain('A repetição mínima não pode passar da máxima.'),
      );
      expect(entry(el, 1).querySelector('.item')?.classList.contains('invalid')).toBe(true);
      const stored = (await TestBed.inject(RoutineRepository).get(routineId))!;
      expect(stored.items[1].repMin).toBe(8);
    });

    it('keeps Save off while nothing changed, and does not scold an untouched routine', async () => {
      const { fixture, el } = await open('/treino/rotinas/:id');
      await loaded(fixture, el);
      expect(button(el, 'Salvar Rotina').disabled).toBe(true);
      expect(text(el)).not.toContain('Dê um nome à rotina.');
      setName(el, 'Treino A · Pernas');
      fixture.detectChanges();
      expect(button(el, 'Salvar Rotina').disabled).toBe(false);
      // Voltar ao nome de partida desfaz a mudança: nada a salvar.
      setName(el, 'Treino A');
      fixture.detectChanges();
      expect(button(el, 'Salvar Rotina').disabled).toBe(true);
    });

    it('keeps Save off and asks for at least one exercise', async () => {
      const { fixture, el } = await open('/treino/rotinas/nova', false);
      await eventually(fixture, () => expect(el.querySelector('form')).not.toBeNull());
      expect(button(el, 'Salvar Rotina').disabled).toBe(true);
      setName(el, 'Só o core');
      fixture.detectChanges();
      expect(text(el)).toContain('Adicione pelo menos um exercício.');
      expect(button(el, 'Salvar Rotina').disabled).toBe(true);
    });

    it('keeps Save in the fixed bar at the bottom, where the notices also live', async () => {
      const { fixture, el } = await open('/treino/rotinas/:id');
      await loaded(fixture, el);
      const bar = el.querySelector('.ui-action-bar')!;
      expect(bar.contains(button(el, 'Salvar Rotina'))).toBe(true);
      expect(bar.contains(button(el, 'Cancelar'))).toBe(true);
      openItem(fixture, el, 2);
      byLabel(el, 'Subir Agachamento livre').click();
      button(el, 'Cancelar').click();
      fixture.detectChanges();
      expect(bar.textContent).toContain('Sair sem salvar?');
    });
  });

  describe('a new routine', () => {
    it('suggests the next letter as the name', async () => {
      const { fixture, el } = await open('/treino/rotinas/nova');
      await eventually(fixture, () => expect(el.querySelector('form')).not.toBeNull());
      expect(el.querySelector('h2')?.textContent).toContain('Nova Rotina');
      expect(el.querySelector<HTMLInputElement>('#routine-name')!.value).toBe('Treino B');
    });

    it('comes with the exercise from its sheet, and the suggestion is not a change to confirm', async () => {
      const { fixture, el, router } = await open('/treino/rotinas/nova?exercicio=prancha');
      await eventually(fixture, () => expect(names(el)).toEqual(['Prancha isométrica']));
      const navigate = vi.spyOn(router, 'navigateByUrl');
      button(el, 'Cancelar').click();
      expect(el.querySelector('.ui-notice.warn')).toBeNull();
      expect(navigate).toHaveBeenCalledWith('/treino/rotinas', { replaceUrl: true });
    });

    it('is no longer unsaved work once saved, before navigating, even if the navigation then fails', async () => {
      const { fixture, el, router } = await open('/treino/rotinas/nova?exercicio=prancha');
      await eventually(fixture, () => expect(names(el)).toHaveLength(1));
      const unsaved = TestBed.inject(UnsavedWork);
      setName(el, 'Só o core');
      fixture.detectChanges();
      expect(unsaved.needsConfirmation()).toBe(true);

      let dirtyWhileNavigating: boolean | undefined;
      vi.spyOn(router, 'navigate').mockImplementation(async () => {
        dirtyWhileNavigating = unsaved.needsConfirmation();
        // O pedaço de código da lista sumiu com a versão nova: a navegação não acontece.
        return false;
      });
      button(el, 'Salvar Rotina').click();
      await vi.waitFor(() => expect(dirtyWhileNavigating).toBeDefined(), { timeout: 3000 });

      expect(dirtyWhileNavigating).toBe(false);
      expect(unsaved.hasUnsaved()).toBe(false);
    });

    it('keeps counting what is typed after the save as unsaved', async () => {
      const { fixture, el, router } = await open('/treino/rotinas/nova?exercicio=prancha');
      await eventually(fixture, () => expect(names(el)).toHaveLength(1));
      const unsaved = TestBed.inject(UnsavedWork);
      setName(el, 'Só o core');
      fixture.detectChanges();
      vi.spyOn(router, 'navigate').mockResolvedValue(false);
      button(el, 'Salvar Rotina').click();
      await vi.waitFor(() => expect(unsaved.needsConfirmation()).toBe(false), { timeout: 3000 });

      setName(el, 'Só o core 2');
      fixture.detectChanges();
      expect(unsaved.needsConfirmation()).toBe(true);
    });

    it('creates the routine with the exercises chosen', async () => {
      const { fixture, el, router } = await open('/treino/rotinas/nova?exercicio=prancha');
      await eventually(fixture, () => expect(names(el)).toHaveLength(1));
      setName(el, 'Só o core');
      fixture.detectChanges();
      button(el, 'Salvar Rotina').click();
      await vi.waitFor(() => expect(router.url).toBe('/treino/rotinas'), { timeout: 3000 });
      const all = await TestBed.inject(RoutineRepository).listAll();
      const created = all.find((routine) => routine.name === 'Só o core')!;
      expect(created.items).toHaveLength(1);
      expect(created.items[0].exerciseId).toBe('prancha');
    });
  });

  describe('leaving', () => {
    it('asks before leaving with changes, and "Continuar Editando" keeps them', async () => {
      const { fixture, el, router } = await open('/treino/rotinas/:id');
      await loaded(fixture, el);
      openItem(fixture, el, 2);
      byLabel(el, 'Subir Agachamento livre').click();
      const navigate = vi.spyOn(router, 'navigateByUrl');
      button(el, 'Cancelar').click();
      fixture.detectChanges();
      expect(text(el)).toContain('Sair sem salvar?');
      expect(navigate).not.toHaveBeenCalled();
      button(el, 'Continuar Editando').click();
      fixture.detectChanges();
      expect(names(el)[1]).toBe('Agachamento livre');
      button(el, 'Cancelar').click();
      fixture.detectChanges();
      button(el, 'Sair sem Salvar').click();
      expect(navigate).toHaveBeenCalledWith('/treino/rotinas', { replaceUrl: true });
    });

    it('leaves at once when nothing changed, and discards nothing in the queue', async () => {
      const { fixture, el, router } = await open('/treino/rotinas/:id');
      await loaded(fixture, el);
      const before = await TestBed.inject(OfflineQueue).items();
      const navigate = vi.spyOn(router, 'navigateByUrl');
      button(el, 'Cancelar').click();
      expect(navigate).toHaveBeenCalledWith('/treino/rotinas', { replaceUrl: true });
      expect(await TestBed.inject(OfflineQueue).items()).toEqual(before);
    });
  });

  describe('settings of the routine', () => {
    it('turns the routine off the sequence and saves it', async () => {
      const { fixture, el, router, routineId } = await open('/treino/rotinas/:id');
      await loaded(fixture, el);
      el.querySelector<HTMLInputElement>('.option input[role="switch"]')!.click();
      fixture.detectChanges();
      button(el, 'Salvar Rotina').click();
      await vi.waitFor(() => expect(router.url).toBe('/treino/rotinas'), { timeout: 3000 });
      expect((await TestBed.inject(RoutineRepository).get(routineId))?.active).toBe(false);
    });

    it('deletes the routine by a tombstone only after the confirmation', async () => {
      const { fixture, el, router, routineId } = await open('/treino/rotinas/:id');
      await loaded(fixture, el);
      button(el, 'Apagar Rotina').click();
      fixture.detectChanges();
      expect(text(el)).toContain('Apagar esta rotina?');
      expect(await TestBed.inject(RoutineRepository).get(routineId)).toBeDefined();
      button(el, 'Manter').click();
      fixture.detectChanges();
      button(el, 'Apagar Rotina').click();
      fixture.detectChanges();
      button(el, 'Apagar').click();
      await vi.waitFor(() => expect(router.url).toBe('/treino/rotinas'), { timeout: 3000 });
      expect(await TestBed.inject(RoutineRepository).get(routineId)).toBeUndefined();
      expect(
        (await TestBed.inject(RoutineRepository).readRaw(routineId))?.deletedAt,
      ).not.toBeNull();
    });
  });
});
