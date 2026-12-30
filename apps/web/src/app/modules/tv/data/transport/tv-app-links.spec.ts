import { androidAppLink, storeLink } from './tv-app-links';

describe('androidAppLink', () => {
  it.each([
    ['com.google.android.youtube.tv', 'https://www.youtube.com'],
    ['com.amazon.amazonvideo.livingroom', 'https://app.primevideo.com'],
    ['com.disney.disneyplus', 'https://www.disneyplus.com'],
  ])('returns the direct URL for %s', (app, url) => {
    expect(androidAppLink(app)).toBe(url);
  });

  it('uses the store link for an unknown package', () => {
    expect(androidAppLink('com.example.unknown')).toBe('market://launch?id=com.example.unknown');
  });
});

describe('storeLink', () => {
  it('URI-encodes special characters in the package name', () => {
    expect(storeLink('package name&more?key=value')).toBe(
      'market://launch?id=package%20name%26more%3Fkey%3Dvalue',
    );
  });
});
