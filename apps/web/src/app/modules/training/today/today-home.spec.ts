import { signal } from '@angular/core';
import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { ConnectivityService } from '../../../core/connectivity/connectivity.service';
import { TrainingSync } from '../data/sync/training-sync';
import { TemplatesSheet } from '../routines/templates-sheet';
import { eventually, item, saveRoutine } from '../shell/screen-test-kit';
import { ProgramSuggestion } from './program-suggestion';
import { RoutinePickerSheet } from './routine-picker-sheet';
import { TodayHome } from './today-home';
import { button, open, text, type Kit } from './today-page-test-kit';
import { TodayStore } from './today-store';
import { WeekCalendar } from './week-calendar';

const HOUR = 3_600_000;

describe('TodayHome', () => {
  afterEach(() => localStorage.clear());

  async function setup(seed?: (kit: Kit) => Promise<unknown>) {
    TestBed.configureTestingModule({ providers: [TodayStore] });
    const kit = await open();
    await seed?.(kit);
    const fixture = TestBed.createComponent(TodayHome);
    const el = fixture.nativeElement as HTMLElement;
    const store = fixture.debugElement.injector.get(TodayStore);
    await eventually(fixture, () => expect(el.querySelector('.routine')).not.toBeNull());
    await fixture.whenStable();
    return { kit, fixture, el, store };
  }

  const child = <T>(fixture: ComponentFixture<TodayHome>, type: new (...args: never[]) => T) =>
    fixture.debugElement.query(By.directive(type))?.componentInstance as T | undefined;

  const routineName = (el: HTMLElement) => el.querySelector('.routine-name')?.textContent?.trim();

  async function twoRoutines() {
    const a = await saveRoutine('Treino A', [item('a1', 'supino-reto', 0)]);
    const b = await saveRoutine('Treino B', [item('b1', 'agachamento', 0)]);
    return [a, b];
  }

  async function programRoutine({ trainingDb }: Kit) {
    await trainingDb.program.put({
      id: 'active',
      programId: 'p',
      updatedAt: 1,
      clientUpdatedAt: 1,
    });
    const routine = await saveRoutine('Peito', [item('a1', 'supino-reto', 0)]);
    await trainingDb.routines.put({ ...routine, programId: 'p', weekdays: [1] });
  }

  const elsewhere =
    (hours: number) =>
    async ({ trainingDb, runtime }: Kit) => {
      const startedAt = runtime.now() - hours * HOUR;
      await trainingDb.sessions.put({
        id: 'outro',
        routineId: null,
        startedAt,
        finishedAt: null,
        note: '',
        feeling: null,
        deviceId: 'outro-aparelho',
        updatedAt: startedAt,
        clientUpdatedAt: startedAt,
        deletedAt: null,
      });
    };

  it('shows the routine chosen in the week calendar', async () => {
    let ids: string[] = [];
    const { fixture, el } = await setup(async () => {
      ids = (await twoRoutines()).map((routine) => routine.id);
    });
    expect(routineName(el)).toBe('Treino A');

    child(fixture, WeekCalendar)!.routineChosen.emit(ids[1]);
    fixture.detectChanges();

    expect(routineName(el)).toBe('Treino B');
  });

  it('forwards the pick of the routine sheet and removes the sheet when it closes', async () => {
    let ids: string[] = [];
    const { fixture, el } = await setup(async () => {
      ids = (await twoRoutines()).map((routine) => routine.id);
    });
    expect(child(fixture, RoutinePickerSheet)).toBeUndefined();

    el.querySelector<HTMLButtonElement>('.routine-settings')!.click();
    fixture.detectChanges();
    const picker = child(fixture, RoutinePickerSheet)!;
    expect(picker.entries().map((entry) => entry.routine.id)).toEqual(ids);
    expect(picker.selectedId()).toBe(ids[0]);

    picker.picked.emit(ids[1]);
    fixture.detectChanges();
    expect(routineName(el)).toBe('Treino B');
    expect(picker.selectedId()).toBe(ids[1]);

    picker.closed.emit();
    fixture.detectChanges();
    expect(child(fixture, RoutinePickerSheet)).toBeUndefined();
  });

  it.each([
    [true, 'Modelo ABC escolhido. Hoje abre no treino do dia.'],
    [false, null],
  ])(
    'rereads the day after a template is created (program: %s) and removes the closed sheet',
    async (program, notice) => {
      const { fixture, el, store } = await setup(programRoutine);
      await eventually(fixture, () => expect(el.querySelector('.links button')).not.toBeNull());
      el.querySelector<HTMLButtonElement>('.links button')!.click();
      fixture.detectChanges();
      const sheet = child(fixture, TemplatesSheet)!;
      store.chooseRoutine('stale');
      const reads = vi.spyOn(store, 'loadHome');

      sheet.created.emit({
        name: 'ABC',
        count: 3,
        missing: 0,
        draft: false,
        historical: false,
        program,
      });
      fixture.detectChanges();

      expect(store.chosenRoutineId()).toBeNull();
      expect(reads).toHaveBeenCalledTimes(1);
      expect(el.querySelector('p.ui-notice.ok span')?.textContent ?? null).toBe(notice);

      sheet.closed.emit();
      fixture.detectChanges();
      expect(child(fixture, TemplatesSheet)).toBeUndefined();
    },
  );

  it('starts the pending routine once a program is selected in the choice sheet', async () => {
    let id = '';
    const { fixture, el, store } = await setup(async () => {
      id = (await saveRoutine('Treino A', [item('a1', 'supino-reto', 0)])).id;
    });
    const started = vi.fn();
    fixture.componentInstance.started.subscribe(started);
    button(el, 'Iniciar Treino').click();
    await eventually(fixture, () => expect(el.querySelector('app-training-sheet')).not.toBeNull());
    const start = vi.spyOn(store, 'start').mockResolvedValue('started');
    const suggestion = fixture.debugElement.query(
      By.css('app-training-sheet app-program-suggestion'),
    ).componentInstance as ProgramSuggestion;

    suggestion.selected.emit(undefined as never);

    await eventually(fixture, () => expect(started).toHaveBeenCalledTimes(1));
    expect(start).toHaveBeenCalledWith(id, undefined);
    expect(el.querySelector('app-training-sheet')).toBeNull();
  });

  it('lets the program suggestion be dismissed only when there is a routine to fall back on', async () => {
    const { fixture, el } = await setup(twoRoutines);
    await eventually(fixture, () => expect(child(fixture, ProgramSuggestion)).toBeDefined());
    const suggestion = child(fixture, ProgramSuggestion)!;
    expect(suggestion.dismissible()).toBe(true);

    suggestion.dismissed.emit();
    fixture.detectChanges();

    expect(el.querySelector('app-program-suggestion')).toBeNull();
  });

  it('keeps the program suggestion fixed on a device without routines', async () => {
    const { fixture } = await setup();

    await eventually(fixture, () => expect(child(fixture, ProgramSuggestion)).toBeDefined());
    expect(child(fixture, ProgramSuggestion)!.dismissible()).toBe(false);
  });

  it.each([
    [true, 'ok', 'Reenviamos o treino.'],
    [false, 'warn', 'Não foi possível reenviar agora.'],
  ])(
    'offers to resend a refused workout and reports the result (sent: %s)',
    async (sent, tone, message) => {
      const { fixture, el, store } = await setup();
      expect(el.querySelector('.failed')).toBeNull();
      const resend = vi.spyOn(store, 'resendFailed').mockResolvedValue(sent);
      store.failedSessionIds.set(['refused']);
      fixture.detectChanges();

      button(el, 'Reenviar Treino').click();

      await eventually(fixture, () =>
        expect(text(el.querySelector(`p.ui-notice.${tone}`)!)).toContain(message),
      );
      expect(resend).toHaveBeenCalledTimes(1);
    },
  );

  it('offers only a manual workout on a rest day, plus another routine when one exists', async () => {
    const { fixture, el, store } = await setup();
    store.plan.set({ routineId: null, resting: true });
    fixture.detectChanges();
    expect(text(el)).toContain('Dia de Descanso');
    expect(button(el, 'Escolher Outra Rotina')).toBeUndefined();

    await saveRoutine('Treino A', [item('a1', 'supino-reto', 0)]);
    await eventually(fixture, () => expect(store.entries()).toHaveLength(1));
    await fixture.whenStable();
    store.plan.set({ routineId: null, resting: true });
    fixture.detectChanges();
    button(el, 'Escolher Outra Rotina').click();
    fixture.detectChanges();
    expect(child(fixture, RoutinePickerSheet)!.selectedId()).toBeNull();

    const start = vi.spyOn(store, 'start').mockResolvedValue('storage-full');
    button(el, 'Iniciar Treino Manual').click();
    await eventually(fixture, () =>
      expect(text(el.querySelector('p.ui-notice.warn')!)).toContain('sem espaço'),
    );
    expect(start).toHaveBeenCalledWith(null, undefined);
  });

  it('does not offer to end a recent workout open on another device', async () => {
    const { el } = await setup(elsewhere(1));

    expect(text(el)).toContain('Termine o treino lá.');
    expect(button(el, 'Encerrar o Treino Esquecido')).toBeUndefined();
  });

  it('keeps or fails to close a forgotten workout without hiding it', async () => {
    const { fixture, el, store } = await setup(elsewhere(13));
    const close = vi.spyOn(store, 'closeForgotten').mockResolvedValue(false);

    button(el, 'Encerrar o Treino Esquecido').click();
    fixture.detectChanges();
    button(el, 'Manter Aberto').click();
    fixture.detectChanges();
    expect(button(el, 'Sim, Encerrar')).toBeUndefined();
    expect(close).not.toHaveBeenCalled();

    button(el, 'Encerrar o Treino Esquecido').click();
    fixture.detectChanges();
    button(el, 'Sim, Encerrar').click();

    await eventually(fixture, () =>
      expect(text(el.querySelector('p.ui-notice.warn')!)).toContain('Não foi possível encerrar'),
    );
    expect(close).toHaveBeenCalledWith('outro');
    expect(text(el)).toContain('Treino Aberto em Outro Aparelho');
  });

  it.each([
    ['without any routine', false],
    ['below the routine of the day', true],
  ])('retries the catalog download %s, only while online', async (_, withRoutine) => {
    const { fixture, el } = await setup(async ({ trainingDb }) => {
      if (withRoutine) await saveRoutine('Treino A', [item('a1', 'supino-reto', 0)]);
      await trainingDb.exercises.clear();
      TestBed.inject(ConnectivityService).online.set(false);
    });
    const pull = vi.spyOn(TestBed.inject(TrainingSync), 'pullNow').mockResolvedValue();
    await eventually(fixture, () => expect(button(el, 'Tentar de Novo')).toBeDefined());
    expect(button(el, 'Tentar de Novo').disabled).toBe(true);

    TestBed.inject(ConnectivityService).online.set(true);
    fixture.detectChanges();
    button(el, 'Tentar de Novo').click();

    expect(pull).toHaveBeenCalledTimes(1);
  });

  it('says the catalog is on its way, with no retry, while it downloads under the routine', async () => {
    const { el } = await setup(async ({ trainingDb }) => {
      await saveRoutine('Treino A', [item('a1', 'supino-reto', 0)]);
      await trainingDb.exercises.clear();
      Object.defineProperty(TestBed.inject(TrainingSync), 'pulling', { value: signal(true) });
    });

    expect(text(el)).toContain('Baixando o catálogo. O treino abre assim que ele chegar.');
    expect(button(el, 'Tentar de Novo')).toBeUndefined();
  });
});
