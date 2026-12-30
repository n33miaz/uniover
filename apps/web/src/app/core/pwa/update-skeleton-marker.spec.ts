import { tvScreenMarker } from './update-skeleton-marker';

describe('tvScreenMarker', () => {
  it.each([
    ['/tv/internet', 'tv-offline-guide'],
    ['/tv/internet/', 'tv-offline-guide'],
  ])('maps %s to %s', (pathname, expected) => {
    expect(tvScreenMarker(pathname)).toBe(expected);
  });

  it.each([
    ['/tv/configurar', 'tv-setup-guide'],
    ['/tv/configurar///', 'tv-setup-guide'],
  ])('maps %s to %s', (pathname, expected) => {
    expect(tvScreenMarker(pathname)).toBe(expected);
  });

  it.each([
    '/tv',
    '/tv/',
    '/tv/livre',
    '/tv/unknown',
    '',
  ])('falls back to tv for %s', (pathname) => {
    expect(tvScreenMarker(pathname)).toBe('tv');
  });
});
