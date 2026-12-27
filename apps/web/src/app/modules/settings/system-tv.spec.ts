import { readTv, readTvKind, readTvOrThrow } from './system-tv';

describe('system TV reading', () => {
  it('accepts only the declared kinds', () => {
    expect(['android', 'samsung', 'roku'].map(readTvKind)).toEqual(['android', 'samsung', 'roku']);
    expect(readTvKind('lg')).toBeNull();
    expect(readTvKind(undefined)).toBeNull();
  });

  it('fills the defaults of a TV that only has id and name', () => {
    expect(readTv({ id: 'tv-1', name: 'Sala' })).toEqual({
      id: 'tv-1',
      name: 'Sala',
      isDefault: false,
      agentSlug: null,
      kind: null,
      online: false,
      allowBackgroundAppClosing: false,
      capabilities: [],
    });
  });

  it('drops list entries that are not text', () => {
    const tv = readTv({
      id: 'tv-1',
      name: 'Sala',
      capabilities: ['tv.power.v1', 1, null],
      restrictedBackgroundPackages: [false, 'com.example.app'],
    });

    expect(tv?.capabilities).toEqual(['tv.power.v1']);
    expect(tv?.restrictedBackgroundPackages).toEqual(['com.example.app']);
  });

  it('rejects a value without id or name', () => {
    expect(readTv(null)).toBeNull();
    expect(readTv({ id: 'tv-1' })).toBeNull();
    expect(() => readTvOrThrow({ name: 'Sala' })).toThrowError('TV em formato inesperado.');
  });
});
