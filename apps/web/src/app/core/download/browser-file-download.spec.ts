import { ErrorHandler } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { BrowserFileDownload, NATIVE_SAVE_MAX_BYTES } from './browser-file-download';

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
});
