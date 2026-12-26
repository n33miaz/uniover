/// <reference types="node" />
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { APP_IDENTITIES, AppKey } from './app-identity';
import {
  APP_NAME,
  APP_REVISION,
  installedIsOutdated,
  oldInstallationIsGone,
  revisionOf,
} from './app-revision';

const CURRENT = `https://x.test/?uniover_app=root&uniover_rev=${APP_REVISION}`;
const OLD = 'https://x.test/?uniover_app=root';

describe('revisionOf', () => {
  it('reads the revision of the start_url: none is the first one, and what is not a number is unknown', () => {
    expect(revisionOf(CURRENT)).toBe(APP_REVISION);
    expect(revisionOf(OLD)).toBe(1);
    expect(revisionOf(`${OLD}&uniover_rev=x`)).toBeNull();
    expect(revisionOf(`${OLD}&uniover_rev=`)).toBeNull();
    expect(revisionOf('not an address')).toBeNull();
  });

  it('is the one every manifest installs, with the current name', () => {
    for (const app of Object.keys(APP_IDENTITIES) as AppKey[]) {
      const file = resolve(process.cwd(), `public${APP_IDENTITIES[app].manifest}`);
      const manifest = JSON.parse(readFileSync(file, 'utf8'));
      expect(revisionOf(new URL(manifest.start_url, 'https://x.test').href), app).toBe(
        APP_REVISION,
      );
      expect(manifest.name, app).toBe(APP_NAME);
    }
  });
});

describe('installedIsOutdated', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
  });
  afterEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    vi.restoreAllMocks();
  });

  it('is true for an icon without the current revision, and stays so across the reloads of the window', () => {
    expect(installedIsOutdated(window, 'root', OLD)).toBe(true);
    expect(installedIsOutdated(window, 'root', null)).toBe(true);
    expect(installedIsOutdated(window, 'pc', null)).toBe(false);
  });

  it('is false for the current or a later installation', () => {
    expect(installedIsOutdated(window, 'root', CURRENT)).toBe(false);
    expect(installedIsOutdated(window, 'root', CURRENT.replace(/\d+$/, '99'))).toBe(false);
  });

  it('is false when this window did not see its own launch', () => {
    expect(installedIsOutdated(window, 'root', null)).toBe(false);
  });

  it('is false for an old link opened inside an installation already known to be current', () => {
    installedIsOutdated(window, 'root', CURRENT);
    sessionStorage.clear();
    expect(installedIsOutdated(window, 'root', OLD)).toBe(false);
    // Each app is one installation.
    expect(installedIsOutdated(window, 'tv', 'https://x.test/tv/?uniover_app=tv')).toBe(true);
  });

  it('stops being true once the window opens by a current icon', () => {
    installedIsOutdated(window, 'root', OLD);
    installedIsOutdated(window, 'root', CURRENT);
    expect(installedIsOutdated(window, 'root', null)).toBe(false);
  });

  it('keeps a lasting proof when the browser changes the stored start_url, one per app', () => {
    expect(installedIsOutdated(window, 'root', OLD, true)).toBe(true);
    sessionStorage.clear();
    expect(installedIsOutdated(window, 'root', CURRENT, true)).toBe(true);
    expect(installedIsOutdated(window, 'root', null, true)).toBe(true);
    expect(installedIsOutdated(window, 'pc', null, true)).toBe(false);
  });

  it('asks for a new proof after the app was only removed, and for none after another was installed', () => {
    installedIsOutdated(window, 'root', OLD, true);
    oldInstallationIsGone(window, 'root', false);
    expect(installedIsOutdated(window, 'root', null, true)).toBe(false);
    expect(installedIsOutdated(window, 'root', OLD, true)).toBe(true);

    oldInstallationIsGone(window, 'root', true);
    // The old icon, or a link copied from it, no longer locks the new installation.
    expect(installedIsOutdated(window, 'root', OLD, true)).toBe(false);
    expect(Object.keys(localStorage)).toEqual(['uniover.app-revision.root']);
  });

  it('is false without storage', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    expect(installedIsOutdated(window, 'root', OLD)).toBe(false);
  });
});
