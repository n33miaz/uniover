import { TestBed } from '@angular/core/testing';
import { UnsavedWork } from '../../../core/pwa/unsaved-work';
import { RestTimerService } from '../data/session-live/rest-timer.service';
import { SessionRepository } from '../data/sessions/session-repository';
import { eventually, item, saveRoutine, seedHistory } from '../shell/screen-test-kit';
import { Location } from '@angular/common';
import { TrainingHeaderActions } from '../shell/training-header-actions';
import { DOUBLE_TAP_MS } from './live-store';
import { WorkoutDay } from './workout-day';
import { WorkoutExercise } from './workout-exercise';
import { button, buttons, open, openHeaderMenu, show, text } from './today-page-test-kit';

describe('TodayPage', () => {
  afterEach(() => localStorage.clear());

  describe('the workout', () => {
    /** Inicia o treino e para na tela do dia (a lista de exercícios), antes de abrir um exercício. */
    async function atDay(exerciseName?: string) {
      const kit = await open();
      if (exerciseName) {
        const exercise = await kit.trainingDb.exercises.get('supino-reto');
        await kit.trainingDb.exercises.put({ ...exercise!, name: exerciseName });
      }
      await seedHistory(kit.trainingDb, 'supino-reto', [[1, 40, 10]]);
      await saveRoutine('Treino A', [
        item('a1', 'supino-reto', 0, { targetSets: 2, restSeconds: 120 }),
        item('a2', 'agachamento', 1, { targetSets: 1 }),
      ]);
      const view = await show(kit);
      await eventually(view.fixture, () => expect(button(view.el, 'Iniciar Treino')).toBeDefined());
      button(view.el, 'Iniciar Treino').click();
      // Sem programa semanal, iniciar oferece a escolha; estes testes seguem sem programa.
      await eventually(view.fixture, () =>
        expect(button(view.el, 'Seguir sem Programa')).toBeDefined(),
      );
      button(view.el, 'Seguir sem Programa').click();
      await eventually(view.fixture, () =>
        expect(kit.harness.routeNativeElement?.matches('app-workout-day')).toBe(true),
      );
      await eventually(view.fixture, () =>
        expect(kit.harness.routeNativeElement?.querySelector('.exercise')).not.toBeNull(),
      );
      return { ...kit, el: kit.harness.routeNativeElement as HTMLElement, fixture: view.fixture };
    }

    async function started() {
      const kit = await atDay();
      kit.el.querySelector<HTMLButtonElement>('.exercise')!.click();
      await eventually(kit.fixture, () =>
        expect(kit.harness.routeNativeElement?.matches('app-workout-exercise')).toBe(true),
      );
      return { ...kit, el: kit.harness.routeNativeElement as HTMLElement };
    }

    it('holds the automatic reload on the day screen too, and keeps holding it when coming back from an exercise', async () => {
      const kit = await atDay();
      const unsaved = TestBed.inject(UnsavedWork);
      await eventually(kit.fixture, () => expect(unsaved.reasons()).toEqual(['session']));
      expect(unsaved.needsConfirmation()).toBe(false);

      // Entra num exercício (outra rota, outro componente) e volta à tela do dia: a guarda não pode ter soltado.
      await kit.harness.navigateByUrl('/treino/sessao/exercicio', WorkoutExercise);
      await eventually(kit.fixture, () => expect(unsaved.reasons()).toEqual(['session']));
      await kit.harness.navigateByUrl('/treino/sessao', WorkoutDay);
      await eventually(kit.fixture, () => expect(unsaved.reasons()).toEqual(['session']));
      expect(unsaved.needsConfirmation()).toBe(false);
    });

    it('shows the day screen with the compact name, one photo card per exercise and the options menu', async () => {
      const { el, fixture } = await atDay();

      expect(el.querySelector('.routine-name')?.textContent?.trim()).toBe('Treino A');
      expect(el.querySelectorAll('.exercise')).toHaveLength(2);
      expect(el.querySelector('.exercise.suggested')?.textContent).toContain(
        'Supino reto com barra',
      );

      openHeaderMenu('workout-menu');
      await eventually(fixture, () =>
        expect(button(document.body, 'Adicionar Exercício')).toBeDefined(),
      );
      expect(button(document.body, 'Cancelar Treino')).toBeDefined();
      // A lista dos exercícios é a própria tela: a linha que a abriria não aparece aqui.
      expect(
        buttons(document.body).some((node) => node.textContent?.includes('Exercícios do Treino')),
      ).toBe(true);
    });

    it('keeps a long exercise name in a title on the day card and live heading', async () => {
      const name =
        'Supino Inclinado com Barra em Banco Ajustável e Pegada Fechada para Peito e Tríceps';
      const kit = await atDay(name);
      const dayName = kit.el.querySelector<HTMLElement>('.exercise .name')!;
      expect(dayName.title).toBe(name);

      kit.el.querySelector<HTMLButtonElement>('.exercise')!.click();
      await eventually(kit.fixture, () =>
        expect(kit.harness.routeNativeElement?.matches('app-workout-exercise')).toBe(true),
      );
      await eventually(kit.fixture, () =>
        expect(
          kit.harness.routeNativeElement?.querySelector<HTMLElement>('app-live-session .name')
            ?.title,
        ).toBe(name),
      );
    });

    it('goes back to the day screen when the last set of an exercise is concluded', async () => {
      const kit = await started();
      const { el, fixture } = kit;
      await eventually(fixture, () => expect(text(el)).toContain('Última Vez e Sugestão'));
      await eventually(fixture, () => expect(button(el, 'Concluir Série').disabled).toBe(false));

      kit.runtime.advance(DOUBLE_TAP_MS + 100);
      button(el, 'Concluir Série').click();
      await eventually(fixture, () => expect(text(el)).toContain('Série 2 de 2'));
      await eventually(fixture, () => expect(button(el, 'Concluir Série').disabled).toBe(false));
      // O voltar desfaz a entrada do registro no histórico (a lista do dia era a anterior).
      const back = vi.spyOn(TestBed.inject(Location), 'back');
      kit.runtime.advance(DOUBLE_TAP_MS + 100);
      button(el, 'Concluir Série').click();

      await eventually(fixture, () => expect(back).toHaveBeenCalledOnce());
      // A última série do exercício não deixa descanso guardado para o próximo exercício.
      expect(TestBed.inject(RestTimerService).active()).toBe(false);
    });

    it('holds nothing but the open session after the last set of the exercise, when no card is left on screen', async () => {
      const kit = await started();
      const { el, fixture } = kit;
      const unsaved = TestBed.inject(UnsavedWork);
      await eventually(fixture, () => expect(button(el, 'Concluir Série').disabled).toBe(false));
      kit.runtime.advance(DOUBLE_TAP_MS + 100);
      button(el, 'Concluir Série').click();
      await eventually(fixture, () => expect(text(el)).toContain('Série 2 de 2'));
      await eventually(fixture, () => expect(button(el, 'Concluir Série').disabled).toBe(false));

      // A última série: a pessoa muda a carga e conclui; o cartão deixa de existir, e o rascunho velho não vale mais nada.
      const load = el.querySelector<HTMLInputElement>('app-live-stepper input')!;
      load.value = '47,5';
      load.dispatchEvent(new Event('input', { bubbles: true }));
      await eventually(fixture, () => expect(unsaved.needsConfirmation()).toBe(true));
      const back = vi.spyOn(TestBed.inject(Location), 'back');
      kit.runtime.advance(DOUBLE_TAP_MS + 100);
      button(el, 'Concluir Série').click();

      await eventually(fixture, () => expect(back).toHaveBeenCalledOnce());
      // O rascunho velho não segura mais nada; só o treino aberto (que segura a recarga automática, sem pedir confirmação).
      await eventually(fixture, () => expect(unsaved.reasons()).toEqual(['session']));
      expect(unsaved.needsConfirmation()).toBe(false);
    });

    it('ending the exercise from the rest card stops the clock, so the next exercise does not open resting', async () => {
      const kit = await started();
      const { el, fixture } = kit;
      await eventually(fixture, () => expect(text(el)).toContain('Última Vez e Sugestão'));
      await eventually(fixture, () => expect(button(el, 'Concluir Série').disabled).toBe(false));
      kit.runtime.advance(DOUBLE_TAP_MS + 100);
      button(el, 'Concluir Série').click();
      await eventually(fixture, () => expect(el.querySelector('.rest')).not.toBeNull());
      expect(TestBed.inject(RestTimerService).active()).toBe(true);

      const back = vi.spyOn(TestBed.inject(Location), 'back');
      button(el, 'Concluir Exercício').click();

      await eventually(fixture, () => expect(back).toHaveBeenCalledOnce());
      expect(TestBed.inject(RestTimerService).active()).toBe(false);
    });

    it('opens the live screen with the routine, the exercise, the numbers of last time and one main button', async () => {
      const { el, fixture } = await started();

      await eventually(fixture, () => expect(text(el)).toContain('Supino reto com barra'));
      expect(el.querySelector('app-live-session h2')?.textContent).toContain('Treino');
      expect(text(el)).toContain('Série 1 de 2');
      await eventually(fixture, () => expect(text(el)).toContain('Última Vez e Sugestão'));
      // A referência fica recolhida até a pessoa tocar: o registro da série é o que importa na tela.
      const hintPanel = () => el.querySelector<HTMLElement>('app-focus-hint .panel')!;
      expect(hintPanel().hidden).toBe(true);
      button(el, 'Última Vez e Sugestão').click();
      await eventually(fixture, () => expect(hintPanel().hidden).toBe(false));
      expect(hintPanel().textContent).toContain('Última vez 40 kg × 10');
      const inputs = Array.from(el.querySelectorAll<HTMLInputElement>('app-live-stepper input'));
      expect(inputs.map((input) => input.value)).toEqual(['40', '10']);
      expect(button(el, 'Concluir Série')).toBeDefined();
    });

    it('concludes a set: it is saved, the rest card appears, and skip closes it', async () => {
      const kit = await started();
      const { el, fixture } = kit;
      await eventually(fixture, () => expect(text(el)).toContain('Última Vez e Sugestão'));

      kit.runtime.advance(DOUBLE_TAP_MS + 100);
      button(el, 'Concluir Série').click();

      await eventually(fixture, () => expect(text(el)).toContain('Descanso'));
      expect(text(el)).toContain('2:00');
      await eventually(fixture, () => expect(text(el)).toContain('meta 2:00'));
      await eventually(fixture, () => expect(text(el)).toContain('Série 2 de 2'));
      const sets = await TestBed.inject(SessionRepository).setsOfSession(
        (await TestBed.inject(SessionRepository).activeSession())!.id,
      );
      expect(sets).toHaveLength(1);
      expect(sets[0]).toMatchObject({ exerciseId: 'supino-reto', weightKg: 40, reps: 10 });

      button(el, 'Pular Descanso').click();
      await eventually(fixture, () => expect(el.querySelector('.rest')).toBeNull());
    });

    it('asks for confirmation while the set card has typed values, and only the open session holds the reload once the set is concluded', async () => {
      const kit = await started();
      const { el, fixture } = kit;
      const unsaved = TestBed.inject(UnsavedWork);
      await eventually(fixture, () => expect(text(el)).toContain('Última Vez e Sugestão'));
      // O cartão chega preenchido com a última vez: sem a pessoa mexer, não há nada a perder (só o treino aberto segura a recarga).
      expect(unsaved.reasons()).toEqual(['session']);
      expect(unsaved.needsConfirmation()).toBe(false);

      const load = el.querySelector<HTMLInputElement>('app-live-stepper input')!;
      load.value = '45';
      load.dispatchEvent(new Event('input', { bubbles: true }));
      await eventually(fixture, () => expect(unsaved.needsConfirmation()).toBe(true));

      kit.runtime.advance(DOUBLE_TAP_MS + 100);
      button(el, 'Concluir Série').click();
      await eventually(fixture, () => expect(text(el)).toContain('Descanso'));
      await eventually(fixture, () => expect(unsaved.needsConfirmation()).toBe(false));
      expect(unsaved.reasons()).toEqual(['session']);
    });

    async function concludedWithWrongLoad() {
      const kit = await started();
      const { el, fixture } = kit;
      await eventually(fixture, () => expect(text(el)).toContain('Última Vez e Sugestão'));
      const load = () => el.querySelector<HTMLInputElement>('app-live-stepper input')!;
      const type = (value: string) => {
        load().value = value;
        load().dispatchEvent(new Event('input', { bubbles: true }));
      };
      type('200');
      kit.runtime.advance(DOUBLE_TAP_MS + 100);
      button(el, 'Concluir Série').click();
      await eventually(fixture, () => expect(text(el)).toContain('Série 2 de 2'));
      await eventually(fixture, () => expect(load().value).toBe('200'));
      const repository = TestBed.inject(SessionRepository);
      const [set] = await repository.setsOfSession((await repository.activeSession())!.id);
      return { ...kit, load, type, repository, set };
    }

    it('fills the next set again after the previous one is corrected', async () => {
      const { fixture, load, repository, set } = await concludedWithWrongLoad();

      await repository.editSet(set.id, { weightKg: 20 });

      await eventually(fixture, () => expect(load().value).toBe('20'));
    });

    it('keeps the typed load of the next set when the previous one is corrected', async () => {
      const { el, fixture, load, type, repository, set } = await concludedWithWrongLoad();
      type('30');

      await repository.editSet(set.id, { weightKg: 20 });

      await eventually(fixture, () => expect(text(el)).toMatch(/20 kg/));
      expect(load().value).toBe('30');
    });

    it('keeps the typed load of the next set when the previous one is deleted', async () => {
      const { el, fixture, load, type, repository, set } = await concludedWithWrongLoad();
      type('30');

      await repository.deleteSet(set.id);

      await eventually(fixture, () => expect(text(el)).toContain('Série 1 de 2'));
      expect(load().value).toBe('30');
    });

    it('keeps the effort (RPE) optional: the same number again clears it, and a chosen one is saved', async () => {
      const kit = await started();
      const { el, fixture } = kit;
      await eventually(fixture, () => expect(text(el)).toContain('Última Vez e Sugestão'));
      const repository = TestBed.inject(SessionRepository);
      const rpe8 = () =>
        Array.from(el.querySelectorAll<HTMLButtonElement>('.rpe-button')).find(
          (node) => node.textContent?.trim() === '8',
        )!;
      // O esforço nasce recolhido: só o botão "Esforço (RPE) opcional" está na tela.
      const rpePanel = () => el.querySelector<HTMLElement>('.rpe')!;
      expect(rpePanel().hidden).toBe(true);
      expect(button(el, 'Esforço (RPE) opcional').getAttribute('aria-expanded')).toBe('false');
      button(el, 'Esforço (RPE) opcional').click();
      await eventually(fixture, () => expect(rpePanel().hidden).toBe(false));
      expect(el.querySelector('.rpe-button[aria-pressed="true"]')).toBeNull();

      rpe8().click();
      await eventually(fixture, () => expect(rpe8().getAttribute('aria-pressed')).toBe('true'));
      rpe8().click();
      await eventually(fixture, () => expect(rpe8().getAttribute('aria-pressed')).toBe('false'));
      kit.runtime.advance(DOUBLE_TAP_MS + 100);
      button(el, 'Concluir Série').click();
      await eventually(fixture, () => expect(text(el)).toContain('Série 2 de 2'));

      // Na série seguinte o esforço volta recolhido, sem a escolha da anterior.
      await eventually(fixture, () => expect(rpePanel().hidden).toBe(true));
      expect(button(el, 'Esforço (RPE) opcional').getAttribute('aria-expanded')).toBe('false');
      button(el, 'Esforço (RPE) opcional').click();
      await eventually(fixture, () => expect(rpePanel().hidden).toBe(false));
      expect(el.querySelector('.rpe-button[aria-pressed="true"]')).toBeNull();

      rpe8().click();
      kit.runtime.advance(DOUBLE_TAP_MS + 100);
      await eventually(fixture, () => expect(rpe8().getAttribute('aria-pressed')).toBe('true'));
      // O botão fica desligado enquanto a série anterior ainda termina de ser gravada e relida: espera-se por ele.
      await eventually(fixture, () => expect(button(el, 'Concluir Série').disabled).toBe(false));
      button(el, 'Concluir Série').click();
      const id = (await repository.activeSession())!.id;
      await vi.waitFor(async () => expect(await repository.setsOfSession(id)).toHaveLength(2));
      const sets = await repository.setsOfSession(id);
      expect(sets.map((set) => set.rpe)).toEqual([null, 8]);
    });

    it('tells a device that cannot vibrate (the iPhone) that the end of rest is only on screen, and one that can that it will vibrate', async () => {
      const without = await started();
      await eventually(without.fixture, () =>
        expect(text(without.el)).toContain('Última Vez e Sugestão'),
      );
      without.runtime.advance(DOUBLE_TAP_MS + 100);
      button(without.el, 'Concluir Série').click();
      await eventually(without.fixture, () =>
        expect(text(without.el)).toContain('Sem vibração: olhe a tela.'),
      );
      TestBed.resetTestingModule();

      Object.defineProperty(navigator, 'vibrate', { configurable: true, value: () => true });
      try {
        const withVibration = await started();
        await eventually(withVibration.fixture, () =>
          expect(text(withVibration.el)).toContain('Última Vez e Sugestão'),
        );
        withVibration.runtime.advance(DOUBLE_TAP_MS + 100);
        button(withVibration.el, 'Concluir Série').click();
        await eventually(withVibration.fixture, () =>
          expect(text(withVibration.el)).toContain('Vibra no fim.'),
        );
      } finally {
        delete (navigator as unknown as Record<string, unknown>)['vibrate'];
      }
    });

    it('keeps the screen switch one touch away, in the workout options, and disables it with the reason when the browser cannot', async () => {
      const { el, fixture } = await started();
      await eventually(fixture, () => expect(text(el)).toContain('Última Vez e Sugestão'));
      expect(el.querySelector('input[role="switch"]:not(.warm input)')).toBeNull();

      openHeaderMenu('live-menu');
      await eventually(fixture, () => expect(button(el, 'Cancelar Treino')).toBeDefined());
      const toggle = el.querySelector<HTMLInputElement>('dialog input[role="switch"]')!;
      expect(toggle.checked).toBe(false);
      expect(toggle.disabled).toBe(true);
      expect(text(toggle.closest('label')!)).toContain('Este navegador não permite.');
    });

    it('says how many sets still wait to be sent, and reads "rest is over" in a polite region', async () => {
      const kit = await started();
      const { el, fixture } = kit;
      await eventually(fixture, () => expect(text(el)).toContain('Última Vez e Sugestão'));
      expect(el.querySelector('.sending')).toBeNull();

      // A contagem de envio pode aparecer antes de o descanso começar: aqui essa ordem é forçada.
      const timer = TestBed.inject(RestTimerService);
      const start = timer.start.bind(timer);
      let releaseStart: () => void = () => undefined;
      const held = new Promise<void>((resolve) => {
        releaseStart = resolve;
      });
      vi.spyOn(timer, 'start').mockImplementation(async (seconds) => {
        await held;
        await start(seconds);
      });

      kit.runtime.advance(DOUBLE_TAP_MS + 100);
      button(el, 'Concluir Série').click();
      await eventually(fixture, () => expect(text(el)).toContain('1 série aguardando envio'));

      const region = el.querySelector('p.ui-visually-hidden[role="status"]')!;
      expect(region.textContent).toBe('');
      expect(timer.active()).toBe(false);
      releaseStart();
      // O relógio só pode andar com o descanso já contando; antes disso o fim seria marcado depois do salto.
      await eventually(fixture, () => expect(timer.active()).toBe(true));
      kit.runtime.advance(125_000);
      await eventually(fixture, () => expect(region.textContent).toBe('Descanso terminou'));
    });

    it('ends the workout from the menu and shows the summary with the numbers done by hand', async () => {
      const kit = await started();
      const { el, fixture } = kit;
      await eventually(fixture, () => expect(text(el)).toContain('Última Vez e Sugestão'));
      kit.runtime.advance(DOUBLE_TAP_MS + 100);
      button(el, 'Concluir Série').click();
      await eventually(fixture, () => expect(text(el)).toContain('Série 2 de 2'));

      openHeaderMenu('live-menu');
      await eventually(fixture, () => expect(button(el, 'Concluir Treino')).toBeDefined());
      button(el, 'Concluir Treino').click();

      // O resumo é outra rota: a tela do registro já saiu de cena.
      const summary = () => kit.harness.routeNativeElement as HTMLElement;
      await eventually(fixture, () => expect(text(summary())).toContain('Treino Concluído'));
      const stats = Array.from(summary().querySelectorAll('.stat')).map((node) => text(node));
      // 40 kg × 10 repetições = 400 kg; uma série de trabalho; nenhum recorde (igualou a última vez).
      expect(stats[0]).toContain('400 kg');
      expect(stats[2]).toContain('1');
      expect(stats[3]).toContain('0');
      expect(text(summary())).toContain('Salvo no aparelho');
      // A seta do topo da casca fecha o resumo, em vez de sair de Hoje.
      expect(TestBed.inject(TrainingHeaderActions).backHandler()).not.toBeNull();
      expect(summary().querySelector('.ui-switch')).toBeNull();
    });
  });
});
