import { APP_IDENTITIES, AppKey } from './app-identity';
import { SCOPED_MODULE_SLUGS } from '../modules/module-slugs';

describe('APP_IDENTITIES', () => {
  const appKeys: AppKey[] = ['root', ...SCOPED_MODULE_SLUGS];

  it('contains exactly the root app and every scoped module app', () => {
    expect(Object.keys(APP_IDENTITIES).sort()).toEqual([...appKeys].sort());
  });

  it.each(appKeys)('defines a complete identity for %s', (app) => {
    const identity = APP_IDENTITIES[app];

    expect(Object.keys(identity).sort()).toEqual(['appleTouchIcon', 'identity', 'manifest']);
    expect(identity.manifest).toMatch(/^\/(?:[a-z]+\/)?manifest\.webmanifest$/);
    expect(identity.appleTouchIcon).toMatch(
      /^\/(?:[a-z]+\/)?apple-touch-icon\.png\?v=[a-f0-9]{10}$/,
    );
    expect(identity.identity).toMatch(/^[a-f0-9]{10}$/);
  });

  it('uses the matching module scope in each app asset path', () => {
    expect(APP_IDENTITIES.root.manifest).toBe('/manifest.webmanifest');
    expect(APP_IDENTITIES.root.appleTouchIcon).toMatch(/^\/apple-touch-icon\.png\?v=/);

    for (const app of SCOPED_MODULE_SLUGS) {
      expect(APP_IDENTITIES[app].manifest).toBe(`/${app}/manifest.webmanifest`);
      expect(APP_IDENTITIES[app].appleTouchIcon).toMatch(
        new RegExp(`^/${app}/apple-touch-icon\\.png\\?v=`),
      );
    }
  });

  it('gives each app its own identity fingerprint', () => {
    const fingerprints = appKeys.map((app) => APP_IDENTITIES[app].identity);

    expect(new Set(fingerprints).size).toBe(appKeys.length);
  });
});
