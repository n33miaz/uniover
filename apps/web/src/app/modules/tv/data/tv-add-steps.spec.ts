import type { AddFoundTv, AddTvKind } from './tv-add-api';
import { ADD_SCREENS, addScreenOf, foundTvLabels, ownName } from './tv-add-steps';

const tv = (id: string, name: string | null, kind: AddTvKind = 'samsung'): AddFoundTv => ({
  id,
  name,
  kind,
  controlled: false,
});

describe('tv add steps', () => {
  it('has three screens: search, accept and connected', () => {
    const steps = ['scan', 'found', 'swap', 'accept', 'done'] as const;
    expect(ADD_SCREENS).toBe(3);
    expect(steps.map(addScreenOf)).toEqual([1, 1, 2, 2, 3]);
  });

  it('falls back to the name of the kind', () => {
    expect(ownName(tv('a', 'Sala'))).toBe('Sala');
    expect(ownName(tv('a', null, 'android'))).toBe('Android TV');
    expect(ownName(tv('a', null, 'roku'))).toBe('Roku');
  });

  it('keeps a unique name without a number', () => {
    expect([...foundTvLabels([tv('a', 'Sala'), tv('b', null)])]).toEqual([
      ['a', 'Sala'],
      ['b', 'Samsung'],
    ]);
  });

  it('numbers equal names in id order, whatever the search order', () => {
    const labels = foundTvLabels([tv('b', null), tv('a', null)]);
    expect(labels.get('a')).toBe('Samsung 1');
    expect(labels.get('b')).toBe('Samsung 2');
  });

  it('skips a number that is already the name of another TV', () => {
    const labels = foundTvLabels([tv('a', 'Sala'), tv('b', 'Sala'), tv('c', 'Sala 1')]);
    expect(labels.get('a')).toBe('Sala 2');
    expect(labels.get('b')).toBe('Sala 3');
    expect(labels.get('c')).toBe('Sala 1');
  });
});
