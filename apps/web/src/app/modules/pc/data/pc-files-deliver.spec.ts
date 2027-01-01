import { TestBed } from '@angular/core/testing';
import {
  BrowserFileDownload,
  NATIVE_SAVE_MAX_BYTES,
  NATIVE_SAVE_PIECES_MAX_BYTES,
} from '../../../core/download/browser-file-download';
import { NativeShell } from '../../../core/native/native-shell';
import { PcFilesDelivery, saveTrouble, typeOfName } from './pc-files-deliver';

const FILE = new File(['a'], 'a.pdf', { type: typeOfName('a.pdf') });

function setup(share: { can: boolean; run?: () => Promise<void> }, inApp = false) {
  const run = vi.fn(share.run ?? (() => Promise.resolve()));
  Object.defineProperty(navigator, 'canShare', { configurable: true, value: () => share.can });
  Object.defineProperty(navigator, 'share', { configurable: true, value: run });
  const save = vi.fn<BrowserFileDownload['saveAndWait']>(() => Promise.resolve());
  TestBed.configureTestingModule({
    providers: [
      { provide: BrowserFileDownload, useValue: { saveAndWait: save } },
      { provide: NativeShell, useValue: { isNativeShell: inApp } },
      { provide: NATIVE_SAVE_MAX_BYTES, useValue: 20 },
      { provide: NATIVE_SAVE_PIECES_MAX_BYTES, useValue: 900 },
    ],
  });
  return { delivery: TestBed.inject(PcFilesDelivery), run, save };
}
const method = () => Promise.resolve({ id: '' });
const OLDER = { save: method };
const NEWER = { ...OLDER, begin: method, append: method, finish: method, cancel: method };
function installApp(files: object): void {
  const value = { Plugins: { UniOverFiles: files } };
  Object.defineProperty(window, 'Capacitor', { configurable: true, value });
}
const failing = (name: string) => () => Promise.reject(new DOMException('', name));

describe('PcFilesDelivery', () => {
  afterEach(() => {
    Reflect.deleteProperty(navigator, 'canShare');
    Reflect.deleteProperty(navigator, 'share');
    Reflect.deleteProperty(window, 'Capacitor');
  });

  it('opens the share sheet with the file when the system accepts it', async () => {
    const { delivery, run, save } = setup({ can: true });
    expect(await delivery.deliver(FILE)).toBe('kept');
    expect(run).toHaveBeenCalledWith({ files: [FILE] });
    expect(save).not.toHaveBeenCalled();
  });

  it('downloads a file the share sheet does not take', async () => {
    const { delivery, run, save } = setup({ can: false });
    expect(await delivery.deliver(FILE)).toBe('kept');
    expect(run).not.toHaveBeenCalled();
    expect(save).toHaveBeenCalledWith(FILE, 'a.pdf', undefined);
  });

  it.each([
    ['NotAllowedError', 'tap', 0],
    ['AbortError', 'closed', 0],
    ['DataError', 'kept', 1],
  ])('after %s the end is: %s, downloads: %i', async (name, done, downloads) => {
    const { delivery, save } = setup({ can: true, run: failing(name) });
    expect(await delivery.deliver(FILE)).toBe(done);
    expect(save).toHaveBeenCalledTimes(downloads);
  });

  it('takes the limit of the Android app, and nothing when it cannot save a file', () => {
    expect(setup({ can: true }).delivery.maxBytes).toBe(Number.POSITIVE_INFINITY);
    TestBed.resetTestingModule();
    expect(setup({ can: true }, true).delivery.maxBytes).toBe(0);
    TestBed.resetTestingModule();
    installApp(OLDER);
    expect(setup({ can: true }, true).delivery.maxBytes).toBe(20);
    TestBed.resetTestingModule();
    installApp(NEWER);
    expect(setup({ can: true }, true).delivery.maxBytes).toBe(900);
  });

  it('an app that saves in pieces takes every type to Downloads, and never opens the share sheet', async () => {
    installApp(NEWER);
    const { delivery, run, save } = setup({ can: true }, true);
    const text = new File(['a'], 'a.txt', { type: typeOfName('a.txt') });
    const options = { progress: vi.fn() };
    expect(await delivery.deliver(text, options)).toBe('kept');
    expect(save).toHaveBeenCalledExactlyOnceWith(text, 'a.txt', options);
    expect(run).not.toHaveBeenCalled();
  });

  it('an older app shares first, then saves', async () => {
    installApp(OLDER);
    const { delivery, run, save } = setup({ can: true, run: failing('DataError') }, true);
    expect(await delivery.deliver(FILE)).toBe('kept');
    expect(run).toHaveBeenCalledOnce();
    expect(save).toHaveBeenCalledOnce();
  });

  it('a refusal of the app is not a saved file', async () => {
    installApp(OLDER);
    const { delivery, save } = setup({ can: false }, true);
    save.mockRejectedValueOnce({ code: 'x' });
    await expect(delivery.deliver(FILE)).rejects.toEqual({ code: 'x' });
  });

  const OLD_APP = 'Atualize o app para trazer arquivos.';
  it.each<[string, object | null, boolean, string, string | null]>([
    ['a browser takes anything', null, false, 'a.pdf', null],
    ['a newer app takes anything', NEWER, false, 'a.pdf', null],
    ['an older app that only shares it', OLDER, true, 'a.txt', null],
    ['an older app that only saves it', OLDER, false, 'a.CSV', null],
    ['an older app that does neither', OLDER, false, 'a.pdf', OLD_APP],
  ])('says before the transfer what it cannot receive: %s', (_, app, can, name, text) => {
    if (app) installApp(app);
    expect(setup({ can }, app !== null).delivery.refusal(name)).toBe(text);
  });

  it('tells a full phone apart', () => {
    expect(saveTrouble({ code: 'full' })).toEqual({
      kind: 'person',
      text: 'Falta espaço no celular. Libere espaço e tente de novo.',
    });
    expect(saveTrouble(new Error())).toEqual({
      kind: 'person',
      text: 'O celular não salvou o arquivo.',
    });
  });
});
