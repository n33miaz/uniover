import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { ConnectivityService } from '../../../core/connectivity/connectivity.service';
import { CatalogRepository } from '../data/catalog/catalog-repository';
import { SessionRepository } from '../data/sessions/session-repository';
import {
  HISTORY_START,
  eventually,
  item,
  saveRoutine,
  seedHistory,
} from '../shell/screen-test-kit';
import { IllustrationPrefetcher } from '../illustrations/illustration-prefetcher';
import { Router } from '@angular/router';
import { addDays, civilDateOf, deviceTimeZone, startOfDay } from '../domain/progress/calendar';
import { TodayHome } from './today-home';
import { TodayStore } from './today-store';
import { button, buttons, open, show, text } from './today-page-test-kit';

const HOUR = 3_600_000;

const dayMs = 86_400_000;
/** Quanto falta, a partir de `now`, para a próxima meia-noite no fuso do aparelho. */
const untilNextMidnight = (now: number) => {
  const zone = deviceTimeZone();
  return startOfDay(addDays(civilDateOf(now, zone), 1), zone) - now;
};

describe('TodayPage', () => {
  afterEach(() => localStorage.clear());

  describe('warming the figures for offline use', () => {
    // O exercício do teste tem um par de figuras (duas poses); o aquecimento só vale quando as duas estão guardadas.
    async function openWarming(warm: ReturnType<typeof vi.fn>) {
      TestBed.overrideProvider(IllustrationPrefetcher, { useValue: { warm } });
      const kit = await open();
      await saveRoutine('Treino A', [item('a1', 'supino-reto', 0)]);
      const shown = await show(kit);
      return shown;
    }

    it('asks again when the network drops halfway, as soon as it is back', async () => {
      let completeFirst: (stored: number) => void = () => undefined;
      const first = new Promise<number>((resolve) => {
        completeFirst = resolve;
      });
      const warm = vi.fn().mockReturnValueOnce(first).mockResolvedValue(2);
      const { fixture } = await openWarming(warm);
      await eventually(fixture, () => expect(warm).toHaveBeenCalledTimes(1));
      expect(warm.mock.calls[0][0]).toEqual(['supino-reto-com-barra']);

      const connectivity = TestBed.inject(ConnectivityService);
      connectivity.online.set(false);
      fixture.detectChanges();
      completeFirst(1);
      await first;
      connectivity.online.set(true);
      await eventually(fixture, () => expect(warm).toHaveBeenCalledTimes(2));
    });

    /**
     * Derruba e devolve a rede e só volta quando a tela parou de pedir: a volta também relê as rotinas, e um pedido
     * atrasado, chegando depois do fim do primeiro download, esconderia o que o teste quer ver.
     */
    async function reconnect(fixture: Awaited<ReturnType<typeof openWarming>>['fixture']) {
      const get = vi.spyOn(TestBed.inject(CatalogRepository), 'get');
      const connectivity = TestBed.inject(ConnectivityService);
      connectivity.online.set(false);
      fixture.detectChanges();
      connectivity.online.set(true);
      fixture.detectChanges();
      let seen = 0;
      await vi.waitFor(
        () => {
          const before = seen;
          seen = get.mock.calls.length;
          expect(seen).toBeGreaterThan(0);
          expect(seen).toBe(before);
        },
        { timeout: 3000, interval: 200 },
      );
    }

    interface Settle {
      resolve: (stored: number) => void;
      reject: (error: Error) => void;
    }

    it.each([
      ['incomplete', (first: Settle) => first.resolve(1), 2],
      ['rejected', (first: Settle) => first.reject(new Error('offline')), 2],
      ['complete', (first: Settle) => first.resolve(2), 1],
    ])(
      'remembers the network coming back while the first download is still running (%s)',
      async (_, settle, calls) => {
        let first!: Settle;
        const pending = new Promise<number>((resolve, reject) => {
          first = { resolve, reject };
        });
        const warm = vi.fn().mockReturnValueOnce(pending).mockResolvedValue(1);
        const { fixture } = await openWarming(warm);
        await eventually(fixture, () => expect(warm).toHaveBeenCalledTimes(1));

        await reconnect(fixture);
        expect(warm).toHaveBeenCalledTimes(1);
        settle(first);

        await eventually(fixture, () => expect(warm).toHaveBeenCalledTimes(calls));
        // Sem um pedido novo, o conjunto que continua incompleto não é buscado em laço.
        await new Promise((resolve) => setTimeout(resolve, 50));
        expect(warm).toHaveBeenCalledTimes(calls);
      },
    );

    it('does not ask again once every file is stored', async () => {
      const warm = vi.fn().mockResolvedValue(2);
      const { fixture } = await openWarming(warm);
      await eventually(fixture, () => expect(warm).toHaveBeenCalledTimes(1));

      const connectivity = TestBed.inject(ConnectivityService);
      connectivity.online.set(false);
      fixture.detectChanges();
      connectivity.online.set(true);
      fixture.detectChanges();
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(warm).toHaveBeenCalledTimes(1);
    });
  });

  describe('the day', () => {
    it('says there are no routines yet, and still lets the person train without one', async () => {
      const kit = await open();
      const { el, fixture } = await show(kit);

      await eventually(fixture, () => expect(text(el)).toContain('Sem Rotinas Ainda'));
      expect(el.querySelector<HTMLAnchorElement>('a[href="/treino/rotinas"]')).not.toBeNull();
      expect(button(el, 'Treino Livre')).toBeDefined();
    });

    it('offers the program choice when starting without a weekly program, and does not start until it is answered', async () => {
      const kit = await open();
      await saveRoutine('Treino A', [item('a1', 'supino-reto', 0)]);
      const { el, fixture } = await show(kit);

      await eventually(fixture, () => expect(button(el, 'Iniciar Treino')).toBeDefined());
      button(el, 'Iniciar Treino').click();

      await eventually(fixture, () =>
        expect(el.querySelector('app-training-sheet')).not.toBeNull(),
      );
      expect(text(el)).toContain('Programa Semanal');
      expect(el.querySelector('app-live-session')).toBeNull();
    });

    it('mostra o calendário antes da rotina e inicia sem a lista de exercícios', async () => {
      const kit = await open();
      await seedHistory(kit.trainingDb, 'supino-reto', [[1, 40, 10]]);
      await saveRoutine('Treino A', [
        item('a1', 'supino-reto', 0, { targetSets: 4, repMin: 6, repMax: 10 }),
        item('a2', 'agachamento', 1, { supersetGroup: 1 }),
        item('a3', 'elevacao', 2, { supersetGroup: 1 }),
      ]);
      const { el, fixture } = await show(kit);

      await eventually(fixture, () => expect(el.querySelector('.routine .go')).not.toBeNull());
      const week = el.querySelector('.week')!;
      const routine = el.querySelector('.routine')!;
      expect(week.compareDocumentPosition(routine) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(el.querySelector('input[type="search"]')).toBeNull();
      expect(routine.querySelector('button.routine-settings')?.getAttribute('aria-label')).toBe(
        'Configurar Rotina',
      );
      // O botão é discreto: três pontos (três subtrechos num só desenho cheio), não a engrenagem.
      const dots = routine.querySelector('button.routine-settings svg path.solid');
      expect(dots?.getAttribute('d')?.match(/z/g)).toHaveLength(3);
      expect(text(routine)).toContain('Treino A');
      // O calendário já diz o dia: nada de data nem da etiqueta "Treino de Hoje" acima ou dentro do cartão.
      expect(el.querySelector('.date, .eyebrow')).toBeNull();
      expect(text(el)).not.toContain('Treino de Hoje');
      expect(routine.querySelector('.routine-top .routine-name')).not.toBeNull();
      expect(text(routine)).toMatch(/3 exercícios · 10 séries · cerca de \d+ min/);
      expect(button(el, 'Iniciar Treino')).toBeDefined();
      expect(el.querySelector('#routine-lines')).toBeNull();
      // O "?" do glossário fica ao lado da ação, sem ocupar uma linha própria.
      const glossary = el.querySelector<HTMLAnchorElement>('.actions a.glossary-link');
      expect(glossary?.getAttribute('href')).toBe('/treino/glossario');
      expect(glossary?.getAttribute('aria-label')).toBe(
        'Entender Programa Semanal, Rotina e Exercício',
      );
    });

    it('offers yesterday workout as a shortcut and opens its summary', async () => {
      const kit = await open();
      await saveRoutine('Treino A', [item('a1', 'supino-reto', 0)]);
      const dayMs = 86_400_000;
      // Começou exatamente 24 h antes do relógio do teste: cai sempre no dia anterior.
      const day = (kit.runtime.now() - dayMs - HISTORY_START) / dayMs;
      await seedHistory(kit.trainingDb, 'supino-reto', [[day, 40, 10]]);
      const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
      const { el, fixture } = await show(kit);

      await eventually(fixture, () => expect(text(el)).toContain('Treino de Ontem'));
      const link = Array.from(el.querySelectorAll<HTMLButtonElement>('.links button')).find(
        (node) => text(node).includes('Treino de Ontem'),
      )!;
      expect(text(link)).toContain('Ver Resumo');
      link.click();

      expect(navigate).toHaveBeenCalledWith(['/treino'], {
        queryParams: { resumo: `supino-reto-treino-${day}`, historico: '1' },
      });
    });

    it('turns to the new day at local midnight with the screen open and visible, with no focus or visibility event', async () => {
      const kit = await open();
      await saveRoutine('Treino A', [item('a1', 'supino-reto', 0)]);
      const dayMs = 86_400_000;
      const day = (kit.runtime.now() - dayMs - HISTORY_START) / dayMs;
      await seedHistory(kit.trainingDb, 'supino-reto', [[day, 40, 10]]);
      const { el, fixture } = await show(kit);
      await eventually(fixture, () => expect(text(el)).toContain('Treino de Ontem'));

      // Só o relógio anda: passa da meia-noite local e o treino de ontem vira o de anteontem.
      kit.runtime.advance(untilNextMidnight(kit.runtime.now()) + 1);

      await eventually(fixture, () => expect(text(el)).toContain('Último Treino'));
      expect(text(el)).not.toContain('Treino de Ontem');
    });

    it.each(['foco', 'visibilidade', 'gravação'])(
      'rearma a meia-noite no novo fuso após %s',
      async (trigger) => {
        const kit = await open();
        kit.runtime.time = Date.parse('2025-10-09T22:00:00Z');
        let zone = 'UTC';
        const resolvedOptions = Intl.DateTimeFormat.prototype.resolvedOptions;
        const options = vi
          .spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions')
          .mockImplementation(function (this: Intl.DateTimeFormat) {
            return { ...resolvedOptions.call(this), timeZone: zone };
          });
        try {
          await saveRoutine('Treino A', [item('a1', 'supino-reto', 0)]);
          const yesterday = (kit.runtime.now() - dayMs - HISTORY_START) / dayMs;
          await seedHistory(kit.trainingDb, 'supino-reto', [[yesterday, 40, 10]]);
          const { el, fixture } = await show(kit);
          await eventually(fixture, () => expect(text(el)).toContain('Treino de Ontem'));
          const store = fixture.debugElement
            .query(By.directive(TodayHome))
            .injector.get(TodayStore);
          const reads = vi.spyOn(store, 'loadHome');
          const timers = kit.runtime.activeTimers;

          zone = 'America/Sao_Paulo';
          if (trigger === 'foco') window.dispatchEvent(new Event('focus'));
          if (trigger === 'visibilidade') document.dispatchEvent(new Event('visibilitychange'));
          if (trigger === 'gravação') {
            await saveRoutine('Treino B', [item('b1', 'supino-reto', 0)]);
            fixture.detectChanges();
          }
          expect(deviceTimeZone()).toBe('America/Sao_Paulo');
          expect(untilNextMidnight(kit.runtime.now())).toBe(5 * HOUR);
          expect(reads).toHaveBeenCalled();
          expect(kit.runtime.activeTimers).toBe(timers);

          reads.mockClear();
          // A meia-noite em UTC passa. Em São Paulo ainda faltam três horas.
          kit.runtime.advance(5 * HOUR - 1);
          expect(reads).not.toHaveBeenCalled();
          kit.runtime.advance(1);
          expect(reads).toHaveBeenCalledTimes(1);
          await eventually(fixture, () => expect(text(el)).toContain('Último Treino'));

          reads.mockClear();
          fixture.destroy();
          kit.runtime.advance(dayMs);
          expect(reads).not.toHaveBeenCalled();
        } finally {
          options.mockRestore();
        }
      },
    );

    it('keeps turning the day on the following midnights, and leaves no timer behind once the screen is gone', async () => {
      const kit = await open();
      await saveRoutine('Treino A', [item('a1', 'supino-reto', 0)]);
      const { fixture } = await show(kit);
      await eventually(fixture, () =>
        expect(fixture.debugElement.query(By.directive(TodayHome))).not.toBeNull(),
      );
      const store = fixture.debugElement.query(By.directive(TodayHome)).injector.get(TodayStore);
      await fixture.whenStable();
      const reads = vi.spyOn(store, 'loadHome');

      kit.runtime.advance(untilNextMidnight(kit.runtime.now()) + 1);
      expect(reads).toHaveBeenCalled();
      reads.mockClear();
      kit.runtime.advance(dayMs);
      expect(reads).toHaveBeenCalled();

      reads.mockClear();
      fixture.destroy();
      kit.runtime.advance(2 * dayMs);
      expect(reads).not.toHaveBeenCalled();
    });

    it('names an older workout "Último Treino" with its date', async () => {
      const kit = await open();
      await saveRoutine('Treino A', [item('a1', 'supino-reto', 0)]);
      await seedHistory(kit.trainingDb, 'supino-reto', [[1, 40, 10]]);
      const { el, fixture } = await show(kit);

      await eventually(fixture, () => expect(text(el)).toContain('Último Treino'));
      expect(text(el)).not.toContain('Treino de Ontem');
      // A data curta cabe na linha; a completa por extenso era cortada no telefone.
      expect(el.querySelector('.links .ui-row-sub')?.textContent?.trim()).toMatch(
        /^[A-Z][a-záç]{2}, \d{1,2} de jun$/,
      );
    });

    it('finds the last valid workout even behind many empty sessions', async () => {
      const kit = await open();
      await saveRoutine('Treino A', [item('a1', 'supino-reto', 0)]);
      await seedHistory(kit.trainingDb, 'supino-reto', [[1, 40, 10]]);
      // Sete sessões encerradas sem nenhuma série, todas mais novas que o treino válido.
      const empty = Array.from({ length: 7 }, (_, index) => {
        const startedAt = HISTORY_START + (index + 2) * 86_400_000;
        return {
          id: `vazio-${index}`,
          routineId: null,
          startedAt,
          finishedAt: startedAt + 60_000,
          note: '',
          feeling: null,
          deviceId: 'd',
          updatedAt: startedAt,
          clientUpdatedAt: startedAt,
          deletedAt: null,
        };
      });
      await kit.trainingDb.sessions.bulkPut(empty);
      const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
      const { el, fixture } = await show(kit);

      await eventually(fixture, () => expect(text(el)).toContain('Último Treino'));
      Array.from(el.querySelectorAll<HTMLButtonElement>('.links button'))
        .find((node) => text(node).includes('Último Treino'))!
        .click();
      expect(navigate).toHaveBeenCalledWith(['/treino'], {
        queryParams: { resumo: 'supino-reto-treino-1', historico: '1' },
      });
    });

    it('keeps the rest of the screen when the local database fails reading the sets', async () => {
      const kit = await open();
      await saveRoutine('Treino A', [item('a1', 'supino-reto', 0)]);
      await seedHistory(kit.trainingDb, 'supino-reto', [[1, 40, 10]]);
      vi.spyOn(TestBed.inject(SessionRepository), 'setsOfSession').mockRejectedValue(
        new Error('indexeddb indisponível'),
      );
      const { el, fixture } = await show(kit);

      // A rotina, o botão e a semana continuam; só o atalho do treino anterior some.
      await eventually(fixture, () => expect(button(el, 'Iniciar Treino')).toBeDefined());
      expect(el.querySelector('.week')).not.toBeNull();
      expect(text(el)).toContain('Treino A');
      expect(text(el)).not.toContain('Último Treino');
      expect(text(el)).not.toContain('Treino de Ontem');
    });

    it('still shows the day card and the shortcuts without the catalog, and only the start waits', async () => {
      const kit = await open();
      await saveRoutine('Treino A', [item('a1', 'supino-reto', 0)]);
      await seedHistory(kit.trainingDb, 'supino-reto', [[1, 40, 10]]);
      await kit.trainingDb.exercises.clear();
      TestBed.inject(ConnectivityService).online.set(false);
      const { el, fixture } = await show(kit);

      await eventually(fixture, () => expect(button(el, 'Iniciar Treino')).toBeDefined());
      expect(button(el, 'Iniciar Treino').disabled).toBe(true);
      expect(button(el, 'Treino Livre').disabled).toBe(true);
      expect(text(el)).toContain('O catálogo ainda não chegou');
      expect(el.querySelector('.week')).not.toBeNull();
      await eventually(fixture, () => expect(text(el)).toContain('Último Treino'));
    });

    it('opens the model comparison from the program shortcut, to switch the program in place', async () => {
      const kit = await open();
      await kit.trainingDb.program.put({
        id: 'active',
        programId: 'p',
        updatedAt: 1,
        clientUpdatedAt: 1,
      });
      await saveRoutine('Segunda · Peito', [item('a1', 'supino-reto', 0)]);
      const routine = (await kit.trainingDb.routines.toArray())[0];
      await kit.trainingDb.routines.put({ ...routine, programId: 'p', weekdays: [1] });
      const { el, fixture } = await show(kit);

      await eventually(fixture, () => expect(el.querySelector('.links button')).not.toBeNull());
      el.querySelector<HTMLButtonElement>('.links button')!.click();
      await eventually(fixture, () =>
        expect(el.querySelector('app-templates-sheet')).not.toBeNull(),
      );
    });

    it('hides the shortcuts when there is no program and no earlier workout', async () => {
      const kit = await open();
      await saveRoutine('Treino A', [item('a1', 'supino-reto', 0)]);
      const { el, fixture } = await show(kit);

      await eventually(fixture, () => expect(button(el, 'Iniciar Treino')).toBeDefined());
      expect(el.querySelector('.links')).toBeNull();
    });

    it('shows the active weekly program with its summary as a shortcut', async () => {
      const kit = await open();
      await kit.trainingDb.program.put({
        id: 'active',
        programId: 'p',
        updatedAt: 1,
        clientUpdatedAt: 1,
      });
      await saveRoutine('Segunda · Peito', [item('a1', 'supino-reto', 0)]);
      const routine = (await kit.trainingDb.routines.toArray())[0];
      await kit.trainingDb.routines.put({ ...routine, programId: 'p', weekdays: [1] });
      const { el, fixture } = await show(kit);

      await eventually(fixture, () => expect(el.querySelector('.links button')).not.toBeNull());
      const link = el.querySelector('.links button')!;
      expect(text(link)).toContain('Programa da Semana');
      expect(text(link)).toContain('Peito');
    });

    it('has a single hidden heading, named like the tab: Treino', async () => {
      const kit = await open();
      await saveRoutine('Treino A', [item('a1', 'supino-reto', 0)]);
      const { el, fixture } = await show(kit);

      await eventually(fixture, () => expect(el.querySelector('.routine')).not.toBeNull());
      const headings = Array.from(el.querySelectorAll('h2.ui-visually-hidden'));
      expect(headings.map((node) => node.textContent?.trim())).toEqual(['Treino']);
    });

    it('blocks the start when another device has a workout open, and offers to end it after 12 hours', async () => {
      const kit = await open();
      await saveRoutine('Treino A', [item('a1', 'supino-reto', 0)]);
      const startedAt = kit.runtime.now() - 13 * HOUR;
      await kit.trainingDb.sessions.put({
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
      const { el, fixture } = await show(kit);

      await eventually(fixture, () =>
        expect(text(el)).toContain('Treino Aberto em Outro Aparelho'),
      );
      expect(text(el)).toContain('há 13 h');
      expect(buttons(el).some((node) => node.textContent?.includes('Iniciar Treino'))).toBe(false);

      button(el, 'Encerrar o Treino Esquecido').click();
      await eventually(fixture, () => expect(text(el)).toContain('As séries dele ficam salvas'));
      button(el, 'Sim, Encerrar').click();
      await eventually(fixture, () => expect(text(el)).toContain('Treino esquecido encerrado'));
      await eventually(fixture, () => expect(button(el, 'Iniciar Treino')).toBeDefined());
    });

    it('asks for a connection when the catalog has not arrived yet', async () => {
      const kit = await open();
      await kit.trainingDb.exercises.clear();
      TestBed.inject(ConnectivityService).online.set(false);
      const { el, fixture } = await show(kit);

      await eventually(fixture, () => expect(text(el)).toContain('O Catálogo Ainda Não Chegou'));
    });

    it('does not offer a program that cannot be chosen without the catalog', async () => {
      const kit = await open();
      await kit.trainingDb.exercises.clear();
      TestBed.inject(ConnectivityService).online.set(false);
      const { el, fixture } = await show(kit);

      await eventually(fixture, () => expect(text(el)).toContain('O Catálogo Ainda Não Chegou'));
      expect(el.querySelector('app-program-suggestion')).toBeNull();
    });
  });

  describe('a workout already open here', () => {
    it('offers to continue it, with the routine and how far it went, and does not offer to start another', async () => {
      const kit = await open();
      const routine = await saveRoutine('Treino A', [
        item('a1', 'supino-reto', 0, { targetSets: 2 }),
        item('a2', 'agachamento', 1, { targetSets: 1 }),
      ]);
      const sessions = TestBed.inject(SessionRepository);
      await sessions.start(routine.id);
      await sessions.addSet({ exerciseId: 'supino-reto', weightKg: 40, reps: 10 });
      const { el, fixture } = await show(kit);

      await eventually(fixture, () => expect(text(el)).toContain('Treino em Andamento'));
      expect(text(el)).toContain('Treino A');
      expect(text(el)).toContain('1 de 3 séries');
      expect(buttons(el).some((node) => node.textContent?.includes('Iniciar Treino'))).toBe(false);

      button(el, 'Continuar Treino').click();
      await eventually(fixture, () => expect(TestBed.inject(Router).url).toBe('/treino/sessao'));
    });
  });
});
