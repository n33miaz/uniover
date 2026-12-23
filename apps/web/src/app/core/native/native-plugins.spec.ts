import { readUniOverFiles } from './native-plugins';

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
});
