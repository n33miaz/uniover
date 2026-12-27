import { localSet } from '../data/progress/progress-data-test-kit';
import type { LiveRecords } from '../domain/progress/records';
import type { LiveEntry, LiveFocus } from './live-plan';
import {
  doneSetRows,
  focusTags,
  planPositionText,
  recordBannerLines,
  setTitleText,
} from './live-text';

const focus = (overrides: Partial<LiveFocus> = {}): LiveFocus => ({
  key: 'item:1',
  itemId: '1',
  planExerciseId: 'supino',
  exerciseId: 'supino',
  setNumber: 2,
  targetSets: 3,
  repMin: 8,
  repMax: 12,
  restSeconds: 60,
  rest: true,
  supersetGroup: null,
  extra: false,
  swapped: false,
  position: 1,
  total: 2,
  chosen: false,
  ...overrides,
});

const entry = (key: string, exerciseId = 'supino'): LiveEntry => ({
  key,
  itemId: key,
  exerciseId,
  planExerciseId: exerciseId,
  doneSets: 0,
  targetSets: 3,
  skipped: false,
  extra: false,
  swapped: false,
});

describe('setTitleText', () => {
  it('names the set against the plan', () => {
    expect(setTitleText(focus())).toBe('Série 2 de 3');
  });

  it('marks a set above the planned count', () => {
    expect(setTitleText(focus({ extra: true }))).toBe('Série extra');
  });

  it('drops the meta when the exercise has none', () => {
    expect(setTitleText(focus({ targetSets: null, extra: true }))).toBe('Série 2');
  });

  it('says nothing with no set in focus', () => {
    expect(setTitleText(null)).toBe('');
  });
});

describe('focusTags', () => {
  it('stays empty for an ordinary set of the routine', () => {
    expect(focusTags(focus(), true)).toEqual([]);
  });

  it('lists what is out of the ordinary, in order', () => {
    expect(focusTags(focus({ swapped: true, supersetGroup: 0, position: null }), true)).toEqual([
      'trocado só hoje',
      'supersérie',
      'extra',
    ]);
  });

  it('only calls an exercise outside the routine extra when there is a routine', () => {
    expect(focusTags(focus({ position: null }), false)).toEqual([]);
  });

  it('says nothing with no set in focus', () => {
    expect(focusTags(null, true)).toEqual([]);
  });
});

describe('planPositionText', () => {
  const plan = [entry('item:1'), entry('item:2', 'remada'), entry('item:3', 'agarro')];

  it('places the exercise among the ones of the day', () => {
    expect(planPositionText(focus({ key: 'item:2' }), plan)).toBe('2 de 3 exercícios');
  });

  it('says one when the workout has a single exercise', () => {
    expect(planPositionText(focus(), [entry('item:1')])).toBe('1 exercício');
  });

  it('says nothing when the exercise is not in the plan or none is in focus', () => {
    expect(planPositionText(focus({ key: 'extra:x' }), plan)).toBe('');
    expect(planPositionText(null, plan)).toBe('');
  });
});

describe('doneSetRows', () => {
  it('numbers only working sets and turns effort and note into the detail', () => {
    const rows = doneSetRows(
      [
        localSet('w', 's', { setType: 'warmup' }),
        localSet('a', 's', { rpe: 8, note: 'ok' }),
        localSet('b', 's'),
      ],
      new Set(['b']),
      'weight_reps',
    );
    expect(rows.map((row) => [row.number, row.text, row.detail, row.record])).toEqual([
      [0, '40 kg × 10', 'aquecimento', false],
      [1, '40 kg × 10', 'esforço 8 · ok', false],
      [2, '40 kg × 10', '', true],
    ]);
  });

  it('writes the set the record type asks for', () => {
    const rows = doneSetRows([localSet('a', 's', { reps: 12 })], new Set(), 'reps_only');
    expect(rows[0].text).toBe('× 12');
  });

  it('returns nothing when no set was done', () => {
    expect(doneSetRows([], new Set(), 'weight_reps')).toEqual([]);
  });
});

describe('recordBannerLines', () => {
  it('says nothing without a banner or without a mark in it', () => {
    expect(recordBannerLines(null)).toEqual([]);
    expect(recordBannerLines({ maxWeight: null, oneRepMax: null })).toEqual([]);
  });

  it('gives one line per mark, rounding the estimate', () => {
    const banner: LiveRecords = {
      maxWeight: { weightKg: 50, previousKg: 45 },
      oneRepMax: { valueKg: 66.66, previousKg: 60.04 },
    };
    expect(recordBannerLines(banner)).toEqual([
      'carga máxima 50 kg (antes 45 kg)',
      '1RM estimado 66,7 kg (antes 60 kg)',
    ]);
  });

  it('shows only the mark that happened', () => {
    const banner: LiveRecords = { maxWeight: null, oneRepMax: { valueKg: 61, previousKg: 60 } };
    expect(recordBannerLines(banner)).toEqual(['1RM estimado 61 kg (antes 60 kg)']);
  });
});
