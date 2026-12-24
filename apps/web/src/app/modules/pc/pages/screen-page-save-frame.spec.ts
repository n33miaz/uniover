import { signal } from '@angular/core';
import { type ScreenPhase } from '../data/screen-connection-state';
import { ScreenPageSaveFrame, offersFrameSaving } from './screen-page-save-frame';

const FAILED = 'Não foi possível salvar a imagem.';

/** A live page with a frame on show; `toBlob` keeps the callback so the test decides when the picture is ready. */
function setup() {
  let ready: BlobCallback | undefined;
  const toBlob = vi.fn<HTMLCanvasElement['toBlob']>((done) => {
    ready = done;
  });
  const canvas = { toBlob } as unknown as HTMLCanvasElement;
  const sources = {
    phase: signal<ScreenPhase>('live'),
    hasFrame: signal(true),
    canvas: vi.fn((): HTMLCanvasElement | undefined => canvas),
    notice: signal<string | null>('previous notice'),
    download: vi.fn<(blob: Blob, filename: string) => void>(),
  };
  return {
    sources,
    toBlob,
    saving: new ScreenPageSaveFrame(sources),
    produce: (blob: Blob | null) => ready!(blob),
  };
}

describe('ScreenPageSaveFrame', () => {
  const png = new Blob(['png'], { type: 'image/png' });

  afterEach(() => vi.useRealTimers());

  it('clears the notice and downloads the picture, named after the moment of the tap', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 0, 2, 15, 4, 5));
    const { sources, saving, toBlob, produce } = setup();

    saving.save();
    expect(toBlob).toHaveBeenCalledExactlyOnceWith(expect.any(Function), 'image/png');
    expect(sources.notice()).toBeNull();
    expect(sources.download).not.toHaveBeenCalled();

    vi.setSystemTime(new Date(2026, 0, 2, 15, 4, 9));
    produce(png);
    expect(sources.download).toHaveBeenCalledExactlyOnceWith(
      png,
      'uniover-tela-2026-01-02-150405.png',
    );
    expect(sources.notice()).toBeNull();
  });

  it('does nothing, and keeps the notice, without a live picture', () => {
    const { sources, saving, toBlob } = setup();
    const blockers: [() => void, () => void][] = [
      [() => sources.phase.set('paused'), () => sources.phase.set('live')],
      [() => sources.hasFrame.set(false), () => sources.hasFrame.set(true)],
      [() => sources.canvas.mockReturnValueOnce(undefined), () => undefined],
    ];
    for (const [apply, undo] of blockers) {
      apply();
      saving.save();
      undo();
    }
    expect(toBlob).not.toHaveBeenCalled();
    expect(sources.notice()).toBe('previous notice');

    saving.save();
    expect(toBlob).toHaveBeenCalledOnce();
  });

  it('shows the notice when the canvas gives no picture', () => {
    const { sources, saving, produce } = setup();
    saving.save();
    produce(null);
    expect(sources.download).not.toHaveBeenCalled();
    expect(sources.notice()).toBe(FAILED);
  });

  it('shows the notice when the canvas refuses to be read', () => {
    const { sources, saving, toBlob } = setup();
    toBlob.mockImplementation(() => {
      throw new DOMException('tainted', 'SecurityError');
    });
    saving.save();
    expect(sources.notice()).toBe(FAILED);
  });

  it('shows the notice when the download fails, and clears it on the next try', () => {
    const { sources, saving, produce } = setup();
    sources.download.mockImplementationOnce(() => {
      throw new RangeError('too large');
    });
    saving.save();
    produce(png);
    expect(sources.notice()).toBe(FAILED);

    saving.save();
    expect(sources.notice()).toBeNull();
    produce(png);
    expect(sources.download).toHaveBeenCalledTimes(2);
    expect(sources.notice()).toBeNull();
  });
});

describe('offersFrameSaving', () => {
  const withFiles = { Capacitor: { Plugins: { UniOverFiles: {} } } } as unknown as Window;
  const withoutFiles = { Capacitor: { Plugins: {} } } as unknown as Window;

  it('offers it in any browser, and in the app only with the file plugin', () => {
    expect(offersFrameSaving(false, withoutFiles)).toBe(true);
    expect(offersFrameSaving(true, withFiles)).toBe(true);
    expect(offersFrameSaving(true, withoutFiles)).toBe(false);
  });
});
