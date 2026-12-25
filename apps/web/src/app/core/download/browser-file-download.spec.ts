import { ErrorHandler } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  BrowserFileDownload,
  NATIVE_SAVE_MAX_BYTES,
  NATIVE_SAVE_PIECES_MAX_BYTES,
  NATIVE_SAVE_PIECE_BYTES,
} from './browser-file-download';

const BROWSER_UA =
  'Mozilla/5.0 (Linux; Android 14; SM-S711B; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/126.0.0.0 Mobile Safari/537.36';
const SHELL_UA = `${BROWSER_UA} UniOverApp/1.0.0`;

type ShellWindow = Window & { Capacitor?: unknown };

describe('BrowserFileDownload', () => {
  const save = vi.fn<(options: unknown) => Promise<void>>();
  const handleError = vi.fn();
  let click: ReturnType<typeof vi.spyOn>;

  function setUp(userAgent: string, maxBytes?: number): BrowserFileDownload {
    vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue(userAgent);
    TestBed.configureTestingModule({
      providers: [
        { provide: ErrorHandler, useValue: { handleError } },
        ...(maxBytes === undefined ? [] : [{ provide: NATIVE_SAVE_MAX_BYTES, useValue: maxBytes }]),
      ],
    });
    return TestBed.inject(BrowserFileDownload);
  }

  beforeEach(() => {
    save.mockReset().mockResolvedValue(undefined);
    handleError.mockReset();
    click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    URL.createObjectURL = vi.fn(() => 'blob:test');
    URL.revokeObjectURL = vi.fn();
    (window as ShellWindow).Capacitor = { Plugins: { UniOverFiles: { save } } };
  });

  afterEach(() => {
    delete (window as ShellWindow).Capacitor;
    vi.restoreAllMocks();
  });

  const csv = () => new Blob(['a;é\n'], { type: 'text/csv;charset=utf-8' });

  it('hands the bytes to the app inside the shell', async () => {
    setUp(SHELL_UA).save(csv(), 'sets.csv');

    await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect(save).toHaveBeenCalledWith({
      name: 'sets.csv',
      mimeType: 'text/csv;charset=utf-8',
      base64: 'YTvDqQo=',
    });
    expect(click).not.toHaveBeenCalled();
  });

  it('clicks a link in a browser, even with the plugin around', () => {
    setUp(BROWSER_UA).save(csv(), 'sets.csv');

    expect(click).toHaveBeenCalledTimes(1);
    expect(save).not.toHaveBeenCalled();
  });

  it('clicks a link in a shell without the plugin', () => {
    delete (window as ShellWindow).Capacitor;

    setUp(SHELL_UA).save(csv(), 'sets.csv');

    expect(click).toHaveBeenCalledTimes(1);
  });

  it('refuses a file above the limit so the caller shows its error', () => {
    const download = setUp(SHELL_UA, 4);

    expect(() => download.save(csv(), 'sets.csv')).toThrow(RangeError);
    expect(save).not.toHaveBeenCalled();
    expect(click).not.toHaveBeenCalled();
  });

  it('does not limit the browser download', () => {
    setUp(BROWSER_UA, 4).save(csv(), 'sets.csv');

    expect(click).toHaveBeenCalledTimes(1);
  });

  it('reports a refusal from the app', async () => {
    const refusal = new Error('refused');
    save.mockRejectedValue(refusal);

    setUp(SHELL_UA).save(csv(), 'sets.csv');

    await vi.waitFor(() => expect(handleError).toHaveBeenCalledWith(refusal));
  });

  describe('saveAndWait', () => {
    /** The app of the pieces: checks each call as the real one does. */
    function pieceApp() {
      const calls: string[] = [];
      const app = {
        save,
        calls,
        received: '',
        busy: false,
        begin: vi.fn(async ({ name, mimeType, size }: Record<string, unknown>) => {
          calls.push(`begin ${name} ${mimeType} ${size}`);
          return { id: 'one' };
        }),
        append: vi.fn(async ({ id, index, base64 }: Record<string, unknown>) => {
          calls.push(`append ${id} ${index}`);
          expect(app.busy).toBe(false);
          app.busy = true;
          await new Promise((resolve) => setTimeout(resolve));
          app.busy = false;
          app.received += atob(String(base64));
        }),
        finish: vi.fn(async ({ id }: Record<string, unknown>) => void calls.push(`finish ${id}`)),
        cancel: vi.fn(async ({ id }: Record<string, unknown>) => void calls.push(`cancel ${id}`)),
      };
      (window as ShellWindow).Capacitor = { Plugins: { UniOverFiles: app } };
      return app;
    }
    function setUpPieces(maxBytes = 100): BrowserFileDownload {
      TestBed.overrideProvider(NATIVE_SAVE_PIECE_BYTES, { useValue: 4 });
      TestBed.overrideProvider(NATIVE_SAVE_PIECES_MAX_BYTES, { useValue: maxBytes });
      return setUp(SHELL_UA, 4);
    }
    const pdf = (text = 'abcdefghij') => new Blob([text], { type: 'application/pdf' });

    it('sends the pieces in order and one at a time, reading only the one of the moment', async () => {
      const app = pieceApp();
      const blob = pdf();
      const slice = vi.spyOn(blob, 'slice');
      const read: number[] = [];
      app.append.mockImplementationOnce(async ({ base64 }) => {
        read.push(slice.mock.calls.length);
        app.received += atob(String(base64));
      });
      const seen: number[] = [];
      await setUpPieces().saveAndWait(blob, 'a.pdf', { progress: (bytes) => seen.push(bytes) });

      expect(app.calls).toEqual([
        'begin a.pdf application/pdf 10',
        'append one 1',
        'append one 2',
        'finish one',
      ]);
      expect(app.append.mock.calls.map(([call]) => call['index'])).toEqual([0, 1, 2]);
      expect(read).toEqual([1]);
      expect(slice.mock.calls).toEqual([
        [0, 4],
        [4, 8],
        [8, 12],
      ]);
      expect(app.received).toBe('abcdefghij');
      expect(seen).toEqual([0, 4, 8, 10]);
      expect(save).not.toHaveBeenCalled();
      expect(click).not.toHaveBeenCalled();
    });

    it('saves an empty file', async () => {
      const app = pieceApp();
      await setUpPieces().saveAndWait(pdf(''), 'a.pdf');
      expect(app.calls).toEqual(['begin a.pdf application/pdf 0', 'finish one']);
    });

    it('a refusal in the middle ends it, with nothing after', async () => {
      const app = pieceApp();
      const refusal = { code: 'full' };
      app.append.mockResolvedValueOnce(undefined).mockRejectedValueOnce(refusal);
      await expect(setUpPieces().saveAndWait(pdf(), 'a.pdf')).rejects.toBe(refusal);
      expect(app.append).toHaveBeenCalledTimes(2);
      expect(app.calls).toEqual(['begin a.pdf application/pdf 10', 'cancel one']);
      expect(save).not.toHaveBeenCalled();
      expect(click).not.toHaveBeenCalled();
    });

    it('a refusal at the beginning has nothing to cancel', async () => {
      const app = pieceApp();
      app.begin.mockRejectedValueOnce({ code: 'busy' });
      await expect(setUpPieces().saveAndWait(pdf(), 'a.pdf')).rejects.toEqual({ code: 'busy' });
      expect(app.calls).toEqual([]);
    });

    it('cancel stops after the piece on the way and tells the app', async () => {
      const app = pieceApp();
      const abort = new AbortController();
      const saving = setUpPieces().saveAndWait(pdf(), 'a.pdf', {
        signal: abort.signal,
        progress: (bytes) => bytes === 4 && abort.abort(),
      });
      await expect(saving).rejects.toMatchObject({ name: 'AbortError' });
      expect(app.calls).toEqual(['begin a.pdf application/pdf 10', 'append one 0', 'cancel one']);
    });

    it('refuses a file above the limit of the pieces before asking the app', async () => {
      const app = pieceApp();
      await expect(setUpPieces(9).saveAndWait(pdf(), 'a.pdf')).rejects.toBeInstanceOf(RangeError);
      expect(app.calls).toEqual([]);
    });

    it('an older app saves at once, and its refusal and its limit reach the caller', async () => {
      const download = setUp(SHELL_UA, 6);
      await download.saveAndWait(csv(), 'sets.csv');
      expect(save).toHaveBeenCalledExactlyOnceWith({
        name: 'sets.csv',
        mimeType: 'text/csv;charset=utf-8',
        base64: 'YTvDqQo=',
      });
      const refusal = new Error('refused');
      save.mockRejectedValueOnce(refusal);
      await expect(download.saveAndWait(csv(), 'sets.csv')).rejects.toBe(refusal);
      expect(handleError).not.toHaveBeenCalled();
      await expect(download.saveAndWait(pdf(), 'a.pdf')).rejects.toBeInstanceOf(RangeError);
      expect(save).toHaveBeenCalledTimes(2);
    });

    it('an app that saves nothing never looks as if it did', async () => {
      delete (window as ShellWindow).Capacitor;
      await expect(setUp(SHELL_UA).saveAndWait(csv(), 'sets.csv')).rejects.toThrow();
      expect(click).not.toHaveBeenCalled();
    });

    it('clicks a link in a browser', async () => {
      pieceApp();
      await setUp(BROWSER_UA, 4).saveAndWait(csv(), 'sets.csv');
      expect(click).toHaveBeenCalledTimes(1);
    });
  });
});
