import { ScreenConnectionState, type ScreenLink } from '../data/screen-connection-state';
import type { ScreenMonitor, ScreenViewerFrame } from '../data/screen-viewer';
import { ScreenPagePicture } from './screen-page-picture';

const LEFT: ScreenMonitor = { id: 3, primary: false, width: 1280, height: 1024, x: -1280, y: 0 };
const MAIN: ScreenMonitor = { id: 7, primary: true, width: 1920, height: 1080 };
const VIEW = { monitor: MAIN, layout: 1 };
const FRAME = { width: 640, height: 360, chunks: [] } as unknown as ScreenViewerFrame;

/** A session in use on the main monitor, before its first frame. */
function setup() {
  const state = new ScreenConnectionState();
  state.monitors.set([LEFT, MAIN]);
  state.monitorId.set(MAIN.id);
  state.layout.set(1);
  const loop = { restart: vi.fn(), answered: vi.fn() };
  const link = { painting: true, loop } as unknown as ScreenLink;
  state.link = link;
  const drawImage = vi.fn();
  const getContext = vi.fn((): unknown => ({ drawImage }));
  const canvas = { width: 1, height: 1, getContext };
  const sources = {
    state,
    canvas: vi.fn((): HTMLCanvasElement | undefined => canvas as unknown as HTMLCanvasElement),
    shown: vi.fn<(link: ScreenLink) => void>(),
  };
  return {
    state,
    link,
    loop,
    drawImage,
    getContext,
    canvas,
    sources,
    picture: new ScreenPagePicture(sources),
  };
}

describe('ScreenPagePicture', () => {
  let bitmap: { width: number; height: number; close: ReturnType<typeof vi.fn> };

  beforeEach(() => {
    bitmap = { width: 640, height: 360, close: vi.fn() };
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(async () => bitmap),
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  describe('paint', () => {
    it('draws the frame in its own size and hands the session back to the page', async () => {
      const { state, link, drawImage, canvas, sources, picture } = setup();
      sources.shown.mockImplementation((shown) => {
        expect(shown.painting).toBe(false);
        expect(state.hasFrame()).toBe(true);
        expect(bitmap.close).toHaveBeenCalledOnce();
      });
      bitmap.width = 600;
      await picture.paint(link, { ...FRAME, width: 600 }, VIEW);

      expect(drawImage).toHaveBeenCalledExactlyOnceWith(bitmap, 0, 0);
      expect([canvas.width, canvas.height]).toEqual([600, 360]);
      expect(picture.ratio()).toBe(600 / 360);
      expect(state.painted()).toBe(VIEW);
      expect(sources.shown).toHaveBeenCalledExactlyOnceWith(link);
    });

    it('drops the frame of a session replaced while the image was decoded', async () => {
      const { state, link, drawImage, sources, picture } = setup();
      const painting = picture.paint(link, FRAME, VIEW);
      state.link = { painting: false } as ScreenLink;
      await painting;

      expect(drawImage).not.toHaveBeenCalled();
      expect(state.hasFrame()).toBe(false);
      expect(sources.shown).not.toHaveBeenCalled();
      expect(bitmap.close).toHaveBeenCalledOnce();
    });

    it('draws nothing without a canvas, and still frees the image', async () => {
      const { state, link, sources, picture } = setup();
      sources.canvas.mockReturnValue(undefined);
      await picture.paint(link, FRAME, VIEW);

      expect(state.hasFrame()).toBe(false);
      expect(sources.shown).not.toHaveBeenCalled();
      expect(bitmap.close).toHaveBeenCalledOnce();
    });

    it('rejects an image that is not the size of the header, or a canvas that cannot draw', async () => {
      const { state, link, getContext, sources, picture } = setup();
      await expect(picture.paint(link, { ...FRAME, height: 361 }, VIEW)).rejects.toThrow();
      getContext.mockReturnValueOnce(null);
      await expect(picture.paint(link, FRAME, VIEW)).rejects.toThrow();

      expect(state.hasFrame()).toBe(false);
      expect(link.painting).toBe(true);
      expect(sources.shown).not.toHaveBeenCalled();
      expect(bitmap.close).toHaveBeenCalledTimes(2);
    });
  });

  describe('paint with the blocks that changed', () => {
    const PARTS = [
      { x: 0, y: 128, width: 128, height: 128, chunks: [] },
      { x: 384, y: 256, width: 256, height: 104, chunks: [] },
    ];
    const BLOCKS = { ...FRAME, sequence: 8, parts: PARTS } as ScreenViewerFrame;
    type Decoded = typeof bitmap;
    const decoded = ({ width, height }: { width: number; height: number }): Decoded => ({
      width,
      height,
      close: vi.fn(),
    });

    /** The image `BLOCKS` changes is on show, and its rectangles decode to `images`. */
    async function shown(images: (Decoded | Error)[]) {
      const made = setup();
      await made.picture.paint(made.link, { ...FRAME, sequence: 7 }, VIEW);
      expect(made.link.shown).toBe(7);
      made.drawImage.mockClear();
      made.sources.shown.mockClear();
      made.link.painting = true;
      const decode = vi.mocked(createImageBitmap);
      for (const image of images) {
        if (image instanceof Error) decode.mockRejectedValueOnce(image);
        else decode.mockResolvedValueOnce(image as unknown as ImageBitmap);
      }
      return made;
    }

    it('draws every rectangle in its place, over the image on show', async () => {
      const images = PARTS.map(decoded);
      const { link, loop, canvas, drawImage, sources, picture } = await shown(images);
      await picture.paint(link, BLOCKS, VIEW);

      expect(drawImage.mock.calls).toEqual([
        [images[0], 0, 128],
        [images[1], 384, 256],
      ]);
      expect([canvas.width, canvas.height]).toEqual([640, 360]);
      expect(picture.ratio()).toBe(640 / 360);
      expect(link.shown).toBe(8);
      expect(sources.shown).toHaveBeenCalledExactlyOnceWith(link);
      expect(loop.restart).not.toHaveBeenCalled();
      for (const image of images) expect(image.close).toHaveBeenCalledOnce();
    });

    it.each<[string, (Decoded | Error)[]]>([
      ['cannot be decoded', [decoded(PARTS[0]!), new Error('decode')]],
      ['decodes to another size', [decoded(PARTS[0]!), decoded({ width: 256, height: 105 })]],
    ])('draws nothing and asks for a whole image when one %s', async (_, images) => {
      const { link, loop, drawImage, sources, picture } = await shown(images);
      await picture.paint(link, BLOCKS, VIEW);

      expect(drawImage).not.toHaveBeenCalled();
      expect(link.painting).toBe(false);
      expect(link.shown).toBe(7);
      expect(sources.shown).not.toHaveBeenCalled();
      expect(loop.restart).toHaveBeenCalledOnce();
      expect(loop.answered).toHaveBeenCalledOnce();
      expect(loop.restart).toHaveBeenCalledBefore(loop.answered);
      for (const image of images) {
        if (!(image instanceof Error)) expect(image.close).toHaveBeenCalledOnce();
      }
    });

    it('asks for a whole image when the one on show was taken off', async () => {
      const { link, loop, canvas, drawImage, picture } = await shown(PARTS.map(decoded));
      canvas.width = canvas.height = 1;
      await picture.paint(link, BLOCKS, VIEW);

      expect(drawImage).not.toHaveBeenCalled();
      expect(loop.restart).toHaveBeenCalledOnce();
    });
  });

  it('accepts a touch only on the frame of the selected monitor, in the last arrangement', async () => {
    const { state, link, picture } = setup();
    expect(picture.touchReady()).toBe(false);
    await picture.paint(link, FRAME, VIEW);
    expect(picture.touchReady()).toBe(true);

    const changes: [() => void, () => void][] = [
      [() => state.reconnecting.set(true), () => state.reconnecting.set(false)],
      [() => state.monitorId.set(LEFT.id), () => state.monitorId.set(MAIN.id)],
      [() => state.monitorId.set(null), () => state.monitorId.set(MAIN.id)],
      [() => state.layout.set(2), () => state.layout.set(1)],
      [() => state.layout.set(null), () => state.layout.set(1)],
      [
        () => state.monitors.set([LEFT, { ...MAIN, width: 1600 }]),
        () => state.monitors.set([LEFT, MAIN]),
      ],
    ];
    for (const [apply, undo] of changes) {
      apply();
      expect(picture.touchReady()).toBe(false);
      undo();
      expect(picture.touchReady()).toBe(true);
    }
  });

  it('places the cursor inside the selected monitor, and hides it outside', () => {
    const { state, picture } = setup();
    expect(picture.pointer()).toBeNull();
    state.cursor.set({ x: 960, y: 270 });
    expect(picture.pointer()).toEqual({ left: 50, top: 25 });
    state.cursor.set({ x: -640, y: 512 });
    expect(picture.pointer()).toBeNull();

    state.monitorId.set(LEFT.id);
    expect(picture.pointer()).toEqual({ left: 50, top: 50 });
    state.cursor.set({ x: 0, y: 512 });
    expect(picture.pointer()).toBeNull();
  });

  it('clears the picture and what described it', async () => {
    const { state, link, canvas, picture } = setup();
    await picture.paint(link, FRAME, VIEW);
    state.cursor.set({ x: 1, y: 1 });
    picture.clear();

    expect([canvas.width, canvas.height]).toEqual([1, 1]);
    expect(state.hasFrame()).toBe(false);
    expect(state.painted()).toBeNull();
    expect(state.cursor()).toBeNull();
    expect(state.monitors()).toEqual([]);
    expect(state.monitorId()).toBeNull();
    expect(state.layout()).toBeNull();
    expect(picture.current()).toBeNull();
  });
});
