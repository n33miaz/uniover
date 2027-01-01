import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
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

  const names = (el: HTMLElement) =>
    Array.from(el.querySelectorAll('.items .item .name')).map((node) => node.textContent?.trim());
  const entry = (el: HTMLElement, index: number) =>
    el.querySelectorAll<HTMLElement>('.items .entry')[index];
  const byLabel = (el: HTMLElement, label: string) =>
    el.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!;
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
});
