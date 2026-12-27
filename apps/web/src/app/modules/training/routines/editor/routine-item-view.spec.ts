import { newDraftItem } from './routine-draft';
import {
  fieldValueOf,
  isLinkedToNext,
  routineItemFields,
  summaryOfItem,
} from './routine-item-view';

const item = { ...newDraftItem('a', 'bench', 0), targetSets: 3, repMin: 8, repMax: 12 };

describe('routine item view', () => {
  it('summarizes the targets, in singular and plural', () => {
    const rest = item.restSeconds;

    expect(summaryOfItem(item)).toBe(`3 séries · 8–12 reps · ${rest} s`);
    expect(summaryOfItem({ ...item, targetSets: 1 })).toBe(`1 série · 8–12 reps · ${rest} s`);
  });

  it('lists the fields in order, with seconds only on the rest value', () => {
    const fields = routineItemFields();

    expect(fields.map((field) => field.key)).toEqual([
      'targetSets',
      'restSeconds',
      'repMin',
      'repMax',
    ]);
    expect(fields.map((field) => fieldValueOf(item, field))).toEqual([
      '3',
      `${item.restSeconds} s`,
      '8',
      '12',
    ]);
  });

  it('links an item only to a following item of the same superset', () => {
    const items = [
      { ...item, supersetGroup: 1 },
      { ...item, supersetGroup: 1 },
      { ...item, supersetGroup: null },
      { ...item, supersetGroup: null },
    ];

    expect(items.map((_, index) => isLinkedToNext(items, index))).toEqual([
      true,
      false,
      false,
      false,
    ]);
    expect(isLinkedToNext(items, 9)).toBe(false);
  });
});
