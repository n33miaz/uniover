import {
  readUniOverFiles,
  readUniOverPhone,
  readUniOverRest,
  readUniOverSchedule,
  readUniOverTv,
  readUniOverVacuum,
  readUniOverVolume,
  readUniOverWake,
  savesInPieces,
} from './native-plugins';

describe('readUniOverFiles', () => {
  const plugin = { save: () => Promise.resolve() };

  it.each<[string, object, unknown]>([
    ['a browser', {}, null],
    ['no plugins', { Capacitor: {} }, null],
    ['an app without the plugin', { Capacitor: { Plugins: {} } }, null],
    ['the app', { Capacitor: { Plugins: { UniOverFiles: plugin } } }, plugin],
  ])('reads the global: %s', (_name, win, expected) => {
    expect(readUniOverFiles(win as Window)).toBe(expected);
  });

  it('knows an app that saves in pieces by all of its methods', () => {
    const method = () => Promise.resolve({ id: '' });
    const pieces = { ...plugin, begin: method, append: method, finish: method, cancel: method };
    expect(savesInPieces(plugin)).toBe(false);
    expect(savesInPieces({ ...pieces, finish: undefined })).toBe(false);
    expect(savesInPieces(pieces)).toBe(true);
  });
});

describe('readUniOverVolume', () => {
  const plugin = {
    setEnabled: () => Promise.resolve(),
    addListener: () => ({ remove: () => undefined }),
  };

  it.each<[string, object, unknown]>([
    ['a browser', {}, null],
    ['an app without the plugin', { Capacitor: { Plugins: {} } }, null],
    [
      'a plugin without the method',
      { Capacitor: { Plugins: { UniOverVolume: { addListener: plugin.addListener } } } },
      null,
    ],
    ['the app', { Capacitor: { Plugins: { UniOverVolume: plugin } } }, plugin],
  ])('reads the global: %s', (_name, win, expected) => {
    expect(readUniOverVolume(win as Window)).toBe(expected);
  });
});

describe('readUniOverTv', () => {
  const plugin = { info: () => Promise.resolve({}) };

  it.each<[string, object, unknown]>([
    ['a browser', {}, null],
    ['an app without the plugin', { Capacitor: { Plugins: {} } }, null],
    ['a plugin without the method', { Capacitor: { Plugins: { UniOverTv: {} } } }, null],
    ['the app', { Capacitor: { Plugins: { UniOverTv: plugin } } }, plugin],
  ])('reads the global: %s', (_name, win, expected) => {
    expect(readUniOverTv(win as Window)).toBe(expected);
  });
});

describe('readUniOverWake', () => {
  const plugin = { wake: () => Promise.resolve() };

  it.each<[string, object, unknown]>([
    ['a browser', {}, null],
    ['an app without the plugin', { Capacitor: { Plugins: {} } }, null],
    ['a plugin without the method', { Capacitor: { Plugins: { UniOverWake: {} } } }, null],
    ['the app', { Capacitor: { Plugins: { UniOverWake: plugin } } }, plugin],
  ])('reads the global: %s', (_name, win, expected) => {
    expect(readUniOverWake(win as Window)).toBe(expected);
  });
});

describe('readUniOverPhone', () => {
  const plugin = { share: () => Promise.resolve() };

  it.each<[string, object, unknown]>([
    ['a browser', {}, null],
    ['an app without the plugin', { Capacitor: { Plugins: {} } }, null],
    ['a plugin without the method', { Capacitor: { Plugins: { UniOverPhone: {} } } }, null],
    ['the app', { Capacitor: { Plugins: { UniOverPhone: plugin } } }, plugin],
  ])('reads the global: %s', (_name, win, expected) => {
    expect(readUniOverPhone(win as Window)).toBe(expected);
  });
});

describe('readUniOverSchedule', () => {
  const plugin = { set: () => Promise.resolve() };

  it.each<[string, object, unknown]>([
    ['a browser', {}, null],
    ['an app without the plugin', { Capacitor: { Plugins: {} } }, null],
    ['a plugin without the method', { Capacitor: { Plugins: { UniOverSchedule: {} } } }, null],
    ['the app', { Capacitor: { Plugins: { UniOverSchedule: plugin } } }, plugin],
  ])('reads the global: %s', (_name, win, expected) => {
    expect(readUniOverSchedule(win as Window)).toBe(expected);
  });
});

describe('readUniOverRest', () => {
  const plugin = { set: () => Promise.resolve(), cancel: () => Promise.resolve() };

  it.each<[string, object, unknown]>([
    ['a browser', {}, null],
    ['an app without the plugin', { Capacitor: { Plugins: {} } }, null],
    ['a plugin without the method', { Capacitor: { Plugins: { UniOverRest: {} } } }, null],
    ['the app', { Capacitor: { Plugins: { UniOverRest: plugin } } }, plugin],
  ])('reads the global: %s', (_name, win, expected) => {
    expect(readUniOverRest(win as Window)).toBe(expected);
  });
});

describe('readUniOverVacuum', () => {
  const plugin = { command: () => Promise.resolve({}) };

  it.each<[string, object, unknown]>([
    ['a browser', {}, null],
    ['an app without the plugin', { Capacitor: { Plugins: {} } }, null],
    ['a plugin without the method', { Capacitor: { Plugins: { UniOverVacuum: {} } } }, null],
    ['the app', { Capacitor: { Plugins: { UniOverVacuum: plugin } } }, plugin],
  ])('reads the global: %s', (_name, win, expected) => {
    expect(readUniOverVacuum(win as Window)).toBe(expected);
  });
});
