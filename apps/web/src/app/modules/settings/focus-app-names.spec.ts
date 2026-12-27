/// <reference types="node" />
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { FOCUS_APP_NAMES } from './focus-app-names';

/** Read from the API itself: an app added to its factory catalog without a name here fails the test. */
const API_CATALOG = resolve(
  process.cwd(),
  '../api/src/Modules/Tv/UniOver.Modules.Tv/Domain/ConfiguredTv.cs',
);

function factoryPackages(): string[] {
  const list = /DefaultFocusPackages \{ get; \} =\s*\[([^\]]*)\]/.exec(
    readFileSync(API_CATALOG, 'utf8'),
  );
  return Array.from(list?.[1].matchAll(/"([^"]+)"/g) ?? [], (match) => match[1]);
}

describe('FOCUS_APP_NAMES', () => {
  it('names every app of the factory catalog of the API, and no other', () => {
    const packages = factoryPackages();
    expect(packages).toContain('com.netflix.ninja');
    expect(Object.keys(FOCUS_APP_NAMES).sort()).toEqual(packages.sort());
  });

  it('gives each app its own name, never a package identifier', () => {
    const names = Object.values(FOCUS_APP_NAMES);
    expect(new Set(names).size).toBe(names.length);
    for (const name of names) expect(name).toMatch(/^[^.]+$/);
  });
});
