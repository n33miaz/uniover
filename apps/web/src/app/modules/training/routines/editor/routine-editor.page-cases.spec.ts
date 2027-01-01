import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { UnsavedWork } from '../../../../core/pwa/unsaved-work';
import { RoutineRepository } from '../../data/routines/routine-repository';
import { catalog, eventually, item, saveRoutine, setupScreen } from '../../shell/screen-test-kit';
import { RoutineEditorPage } from './routine-editor.page';

describe('RoutineEditorPage', () => {
  async function open(url: string) {
    const kit = await setupScreen([
      { path: 'treino/rotinas/nova', component: RoutineEditorPage },
      { path: '**', children: [] },
    ]);
    await kit.trainingDb.exercises.bulkPut(catalog());
    await saveRoutine('Treino A', [
      item('i1', 'supino-reto', 0, { targetSets: 4, repMin: 6, repMax: 10, restSeconds: 120 }),
      item('i2', 'supino-inclinado', 1),
      item('i3', 'agachamento', 2),
    ]);
    const harness = await kit.harness();
    await harness.navigateByUrl(url, RoutineEditorPage);
    const el = harness.routeNativeElement as HTMLElement;
    return { ...kit, fixture: harness.fixture, el, router: TestBed.inject(Router) };
  }

  const names = (el: HTMLElement) =>
    Array.from(el.querySelectorAll('.items .item .name')).map((node) => node.textContent?.trim());
  const button = (el: HTMLElement, label: string) =>
    Array.from(el.querySelectorAll<HTMLButtonElement>('button')).find(
      (node) => node.textContent?.trim() === label,
    )!;
  const setName = (el: HTMLElement, value: string) => {
    const input = el.querySelector<HTMLInputElement>('#routine-name')!;
    input.value = value;
    input.dispatchEvent(new Event('input'));
  };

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
});
