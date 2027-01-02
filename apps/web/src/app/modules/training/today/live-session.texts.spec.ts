import { localSet } from '../data/progress/progress-data-test-kit';
import { localExercise } from '../data/sync/training-test-kit';
import { EXERCISE_ILLUSTRATIONS, illustrationUrl } from '../illustrations/illustration-map';
import type { LiveEntry } from './live-plan';
import {
  type Banner,
  entry,
  focusOf,
  illustrated,
  infoOf,
  open,
  setupLiveSession,
  stubs,
  view,
} from './live-session-test-kit';

describe('LiveSession', () => {
  setupLiveSession();

  describe('texts', () => {
    it('names the set', () => {
      open();
      expect(view.setTitle()).toBe('Série 2 de 3');
      stubs.live.focus.set(focusOf({ setNumber: 4, extra: true }));
      expect(view.setTitle()).toBe('Série extra');
      stubs.live.focus.set(focusOf({ targetSets: null, extra: true }));
      expect(view.setTitle()).toBe('Série 2');
      stubs.live.focus.set(null);
      expect(view.setTitle()).toBe('');
    });

    it('shows the rep range', () => {
      open();
      expect(view.repsRange()).toBe('8–12');
      stubs.live.focus.set(focusOf({ repMin: 5, repMax: 5 }));
      expect(view.repsRange()).toBe('5');
      stubs.live.focus.set(null);
      expect(view.repsRange()).toBe('');
    });

    it('tags only what is out of the ordinary', () => {
      open();
      expect(view.tags()).toEqual([]);
      stubs.live.focus.set(focusOf({ swapped: true, supersetGroup: 0, position: null }));
      expect(view.tags()).toEqual(['trocado só hoje', 'supersérie']);
      stubs.live.routine.set({});
      expect(view.tags()).toEqual(['trocado só hoje', 'supersérie', 'extra']);
      stubs.live.focus.set(null);
      expect(view.tags()).toEqual([]);
    });

    it('gives the position of the exercise in the plan', () => {
      open();
      expect(view.positionText()).toBe('');
      const plan = (entries: LiveEntry[]) =>
        stubs.live.plan.set({ entries, focus: null, planDone: false });
      plan([entry('item:1', 'supino')]);
      expect(view.positionText()).toBe('1 exercício');
      plan([entry('item:0', 'remada'), entry('item:1', 'supino')]);
      expect(view.positionText()).toBe('2 de 2 exercícios');
      stubs.live.focus.set(null);
      expect(view.positionText()).toBe('');
    });

    it('shows last time, the suggestion and the first time only for the exercise in focus', () => {
      open();
      const read = () => [view.lastText(), view.suggestion(), view.firstTime()];
      expect(read()).toEqual([null, null, false]);

      const sets = [{ weightKg: 40, reps: 10, durationS: null }];
      stubs.live.info.set(infoOf({ exerciseId: 'other', sets, weightKg: 45 }));
      expect(read()).toEqual([null, null, false]);

      stubs.live.info.set(infoOf({ sets, weightKg: 45 }));
      expect(view.lastText()).toContain('40');
      expect(view.suggestion()?.text).toBe('45 kg × 8–12');
      expect(view.suggestion()?.reason).toContain('topo da faixa');
      expect(view.firstTime()).toBe(false);

      stubs.live.info.set(infoOf({ sets: [] }));
      expect(read()).toEqual([null, null, false]);
      stubs.live.info.set(infoOf({ sets: null }));
      expect(read()).toEqual([null, null, true]);

      stubs.live.info.set(infoOf({ sets, weightKg: 45 }));
      stubs.live.focusExercise.set(localExercise('supino', { recordType: 'reps_only' }));
      expect(view.suggestion()).toBeNull();
      stubs.live.focusExercise.set(undefined);
      expect(read()).toEqual([null, null, false]);
    });

    it('lists done sets, numbering only working sets', () => {
      open();
      stubs.live.focusSets.set([
        localSet('w', 's', { setType: 'warmup' }),
        localSet('a', 's', { rpe: 8, note: 'ok' }),
        localSet('b', 's'),
      ]);
      stubs.live.recordFlags.set(new Set(['b']));
      expect(view.doneRows().map((row) => [row.number, row.detail, row.record])).toEqual([
        [0, 'aquecimento', false],
        [1, 'esforço 8 · ok', false],
        [2, '', true],
      ]);
      expect(view.doneRows()[2].text).toContain('40');
      stubs.live.focusExercise.set(undefined);
      expect(view.doneRows()).toEqual([]);
    });

    it('describes records with one line per mark, rounding the estimate', () => {
      open();
      expect(view.bannerLines()).toEqual([]);
      expect(view.recordText()).toBeNull();
      stubs.live.banner.set({ maxWeight: null, oneRepMax: null } as Banner);
      expect(view.recordText()).toBeNull();
      stubs.live.banner.set({
        maxWeight: { weightKg: 50, previousKg: 45 },
        oneRepMax: { valueKg: 66.66, previousKg: 60.04 },
      } as Banner);
      expect(view.recordText()).toBe(
        'carga máxima 50 kg (antes 45 kg)\n1RM estimado 66,7 kg (antes 60 kg)',
      );
    });

    it('announces the end of rest and the pending sets', () => {
      open();
      expect(view.restOverText()).toBe('');
      expect(view.awaitingText()).toBeNull();
      stubs.timer.over.set(true);
      stubs.today.awaitingSets.set(1);
      expect(view.restOverText()).toBe('Descanso terminou');
      expect(view.awaitingText()).toBe('1 série aguardando envio');
      stubs.today.awaitingSets.set(3);
      expect(view.awaitingText()).toBe('3 séries aguardando envio');
    });
  });

  describe('exercise data', () => {
    it('has a thumbnail only for an illustrated exercise', () => {
      open();
      expect(view.thumb()).toBeNull();
      stubs.live.focusExercise.set(localExercise('x', { slug: illustrated }));
      expect(view.thumb()).toBe(illustrationUrl(EXERCISE_ILLUSTRATIONS[illustrated].frames[0]));
      stubs.live.focusExercise.set(undefined);
      expect(view.thumb()).toBeNull();
    });

    it('offers steps when there are instructions or a drawing', () => {
      open();
      expect(view.hasSteps()).toBe(false);
      stubs.live.focusExercise.set(
        localExercise('x', { slug: 'no-drawing', instructions: ['Desça'] }),
      );
      expect(view.hasSteps()).toBe(true);
      stubs.live.focusExercise.set(localExercise('x', { slug: illustrated, instructions: [] }));
      expect(view.hasSteps()).toBe(true);
      stubs.live.focusExercise.set(undefined);
      expect(view.hasSteps()).toBe(false);
    });

    it('can switch only with a routine item in focus', () => {
      open();
      expect(view.canSwitch()).toBe(true);
      stubs.live.focus.set(focusOf({ itemId: null }));
      expect(view.canSwitch()).toBe(false);
      stubs.live.focus.set(null);
      expect(view.canSwitch()).toBe(false);
    });

    it('excludes the routine from swaps, except the original of a swapped exercise', () => {
      open();
      expect([...view.names()]).toEqual([['supino', 'Supino']]);
      stubs.live.plan.set({
        entries: [entry('item:1', 'halter', 'supino')],
        focus: null,
        planDone: false,
      });
      expect(view.swapExcluded()).toEqual(['halter', 'supino']);
      stubs.live.focus.set(focusOf({ swapped: true }));
      expect(view.swapExcluded()).toEqual(['halter']);
      stubs.live.focus.set(null);
      expect(view.swapExcluded()).toEqual(['halter', 'supino']);
    });
  });
});
