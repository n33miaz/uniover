import { INSTALLER_FILE_PATH } from './installer-file';

describe('the files the service worker lets through', () => {
  it.each(['/conectar/uniover.exe', '/conectar/conectar-uniover.cmd', '/instalar/uniover.apk'])(
    '%s goes to the network',
    (path) => {
      expect(INSTALLER_FILE_PATH.test(path)).toBe(true);
    },
  );

  it.each([
    '/instalar',
    '/instalar/',
    '/instalar/app.json',
    '/conectar',
    '/uniover.apk',
    '/tv/x.apk',
  ])('%s keeps opening the app', (path) => {
    expect(INSTALLER_FILE_PATH.test(path)).toBe(false);
  });
});
