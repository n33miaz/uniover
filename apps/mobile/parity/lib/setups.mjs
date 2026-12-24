import { readFileSync } from 'node:fs';
import { SCREENS } from './screens.mjs';

/**
 * Turns the content of `setups.json` into a list of `{ name, scheme, size, signedIn, pages }`. A public page is only an
 * address; a signed-in one is a screen of `screens.mjs`.
 */
export function parseSetups({ signedInScreens, setups }) {
  const names = new Set();
  return setups.map(({ name, scheme, size, signedIn = false, routes, except = [] }) => {
    const refuse = (reason) => {
      throw new Error(`setups.json, ${name}: ${reason}`);
    };
    if (names.has(name)) refuse('is there twice');
    names.add(name);
    if (!['light', 'dark'].includes(scheme)) refuse('scheme must be light or dark');
    if (!/^\d+x\d+$/.test(size)) refuse('size must be <width>x<height>, in px of the device');
    for (const screen of except) {
      if (!signedInScreens.includes(screen)) refuse(`${screen} is not in signedInScreens`);
    }
    const pages = signedIn
      ? signedInScreens
          .filter((screen) => !except.includes(screen))
          .map((screen) => ({
            name: screen,
            ...(SCREENS[screen] ?? refuse(`${screen} is not a screen of lib/screens.mjs`)),
          }))
      : routes.map((path) => ({ name: path, path }));
    return { name, scheme, size, signedIn, pages };
  });
}

export const readSetups = () =>
  parseSetups(JSON.parse(readFileSync(new URL('../setups.json', import.meta.url), 'utf8')));

/** The setup called `name`; without a name, the first one of the file. */
export function findSetup(setups, name = setups[0].name) {
  const setup = setups.find((candidate) => candidate.name === name);
  if (!setup) {
    throw new Error(`no setup ${name} in: ${setups.map((candidate) => candidate.name).join(', ')}`);
  }
  return setup;
}
