import { TestBed } from '@angular/core/testing';
import {
  BrowserFileDownload,
  NATIVE_SAVE_MAX_BYTES,
} from '../../../core/download/browser-file-download';
import { NativeShell } from '../../../core/native/native-shell';
import { PcFilesDelivery, typeOfName } from './pc-files-deliver';

const FILE = new File(['a'], 'a.pdf', { type: typeOfName('a.pdf') });

function setup(share: { can: boolean; run?: () => Promise<void> }, inApp = false) {
  const run = vi.fn(share.run ?? (() => Promise.resolve()));
  Object.defineProperty(navigator, 'canShare', { configurable: true, value: () => share.can });
  Object.defineProperty(navigator, 'share', { configurable: true, value: run });
  const save = vi.fn();
  TestBed.configureTestingModule({
    providers: [
      { provide: BrowserFileDownload, useValue: { save } },
      { provide: NativeShell, useValue: { isNativeShell: inApp } },
      { provide: NATIVE_SAVE_MAX_BYTES, useValue: 20 },
    ],
  });
  return { delivery: TestBed.inject(PcFilesDelivery), run, save };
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
    expect(await delivery.deliver(FILE)).toBe(true);
    expect(run).toHaveBeenCalledWith({ files: [FILE] });
    expect(save).not.toHaveBeenCalled();
  });

  it('downloads a file the share sheet does not take', async () => {
    const { delivery, run, save } = setup({ can: false });
    expect(await delivery.deliver(FILE)).toBe(true);
    expect(run).not.toHaveBeenCalled();
    expect(save).toHaveBeenCalledWith(FILE, 'a.pdf');
  });

  it.each([
    ['NotAllowedError', false, 0],
    ['AbortError', true, 0],
    ['DataError', true, 1],
  ])('after %s the file is handed over: %s, downloads: %i', async (name, done, downloads) => {
    const { delivery, save } = setup({ can: true, run: failing(name) });
    expect(await delivery.deliver(FILE)).toBe(done);
    expect(save).toHaveBeenCalledTimes(downloads);
  });

  it('takes the limit of the Android app, and nothing when it cannot save a file', () => {
    expect(setup({ can: true }).delivery.maxBytes).toBe(Number.POSITIVE_INFINITY);
    TestBed.resetTestingModule();
    expect(setup({ can: true }, true).delivery.maxBytes).toBe(0);
    TestBed.resetTestingModule();
    const plugins = { UniOverFiles: { save: vi.fn() } };
    Object.defineProperty(window, 'Capacitor', { configurable: true, value: { Plugins: plugins } });
    expect(setup({ can: true }, true).delivery.maxBytes).toBe(20);
  });
});
