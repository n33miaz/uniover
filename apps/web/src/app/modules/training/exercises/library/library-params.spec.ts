import { convertToParamMap } from '@angular/router';
import {
  type LibraryParams,
  isFiltered,
  parseLibraryParams,
  toCatalogQuery,
  toQueryParams,
} from './library-params';

const EMPTY: LibraryParams = { q: '', group: '', muscle: '', equipment: '' };

describe('library params', () => {
  it('reads the filters from the address', () => {
    const params = parseLibraryParams(
      convertToParamMap({ q: 'supino', group: 'chest', equipment: 'barbell' }),
    );
    expect(params).toEqual({ q: 'supino', group: 'chest', muscle: '', equipment: 'barbell' });
  });

  it('ignores ids the app does not know instead of filtering everything out', () => {
    const params = parseLibraryParams(
      convertToParamMap({ group: 'asas', muscle: 'nada', equipment: 'rede' }),
    );
    expect(params).toEqual(EMPTY);
  });

  it('lets a muscle (from the body map) stand alone: the group is dropped', () => {
    const params = parseLibraryParams(convertToParamMap({ muscle: 'triceps', group: 'chest' }));
    expect(params).toMatchObject({ muscle: 'triceps', group: '' });
  });

  it('writes only the filled filters, and leaves the rest out of the address', () => {
    expect(toQueryParams({ q: 'supino', group: '', muscle: '', equipment: 'barbell' })).toEqual({
      q: 'supino',
      group: null,
      muscle: null,
      equipment: 'barbell',
    });
    expect(toQueryParams({ ...EMPTY, q: '   ' })['q']).toBeNull();
  });

  it('keeps a standalone muscle and equipment through the address and back', () => {
    const params = { ...EMPTY, muscle: 'triceps', equipment: 'barbell' };

    const restored = parseLibraryParams(convertToParamMap(toQueryParams(params)));

    expect(toCatalogQuery(restored)).toEqual({
      text: '',
      group: undefined,
      muscle: 'triceps',
      equipment: 'barbell',
    });
    expect(restored).toEqual(params);
  });

  it('builds the catalog query: empty fields do not filter', () => {
    expect(toCatalogQuery(EMPTY)).toEqual({
      text: '',
      group: undefined,
      muscle: undefined,
      equipment: undefined,
    });
    expect(toCatalogQuery({ q: 'a', group: 'legs', muscle: '', equipment: 'cable' })).toMatchObject(
      { text: 'a', group: 'legs', equipment: 'cable' },
    );
  });

  it('knows when anything is filtering', () => {
    expect(isFiltered(EMPTY)).toBe(false);
    expect(isFiltered({ ...EMPTY, q: '  ' })).toBe(false);
    expect(isFiltered({ ...EMPTY, muscle: 'chest' })).toBe(true);
  });
});
