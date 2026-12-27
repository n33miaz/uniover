import { DEFAULT_IMAGE_VIEW, ImageView, MAX_ZOOM } from './screen-image-view';
import { RELATIVE_MAX, tapTarget } from './screen-touch';
import type { ScreenMonitor } from './screen-viewer';

const MONITOR: ScreenMonitor = { id: 7, primary: true, width: 1920, height: 1080 };
const LAYOUT = 0xdead_beef;

describe('ImageView', () => {
  it('starts at 1x and maps points straight through', () => {
    const view = new ImageView(400, 225);
    expect(view.toImage({ x: 120, y: 60 })).toEqual({ x: 120, y: 60 });
  });

  it('zooms around the fingers and maps the same screen point back to the image', () => {
    const view = new ImageView(400, 225);
    view.pinch(2, { x: 200, y: 100 }, 0, 0);
    expect(view.scale).toBe(2);
    expect(view.toImage({ x: 200, y: 100 })).toEqual({ x: 200, y: 100 });
    expect(view.toImage({ x: 0, y: 0 })).toEqual({ x: 100, y: 50 });
  });

  it('pinching while the fingers move keeps the image point that was between them under them', () => {
    const view = new ImageView(400, 225);
    view.pinch(2, { x: 200, y: 100 }, 0, 0);
    // O ponto da imagem sob o centro anterior dos dedos (180, 90)...
    const under = view.toImage({ x: 180, y: 90 });
    // ...os dedos afastam (1,5x) e andam 20 px à direita e 10 px para baixo: o centro novo é (200, 100).
    view.pinch(1.5, { x: 200, y: 100 }, 20, 10);
    expect(view.scale).toBe(3);
    const now = view.toImage({ x: 200, y: 100 });
    expect(now.x).toBeCloseTo(under.x, 9);
    expect(now.y).toBeCloseTo(under.y, 9);
  });

  it('an image that changes size keeps showing the same part and says so, so the page applies the new transform first', () => {
    const view = new ImageView(400, 225);
    view.pinch(2, { x: 400, y: 225 }, 0, 0);
    expect([view.panX, view.panY]).toEqual([-400, -225]);
    expect(view.resize(400, 225)).toBe(false);
    expect(view.resize(200, 112.5)).toBe(true);
    expect([view.panX, view.panY]).toEqual([-200, -112.5]);
    expect(view.size).toEqual({ width: 200, height: 112.5 });
  });

  it('never goes past the zoom limits nor leaves the frame, at any zoom', () => {
    const keep = DEFAULT_IMAGE_VIEW.keepVisiblePx;
    const view = new ImageView(400, 225);
    view.pinch(100, { x: 0, y: 0 }, 0, 0);
    expect(view.scale).toBe(MAX_ZOOM);
    view.pinch(0.001, { x: 0, y: 0 }, 0, 0);
    expect(view.scale).toBe(1);
    view.pinch(2, { x: 200, y: 100 }, 900, 900);
    expect([view.panX, view.panY]).toEqual([400 - keep, 225 - keep]);
    view.pinch(1, { x: 0, y: 0 }, -9000, -9000);
    expect([view.panX, view.panY]).toEqual([keep - 800, keep - 450]);
  });

  describe('in a frame taller than the image', () => {
    const FRAME = { left: 0, top: 0, width: 400, height: 600 };
    function framed(config = DEFAULT_IMAGE_VIEW) {
      const view = new ImageView(400, 225, config);
      view.resize(400, 225, FRAME);
      return view;
    }

    it('moves at zoom 1 into the empty part and maps a touch to the pixel under it', () => {
      const view = framed();
      expect(view.changed).toBe(false);
      view.move(30, 300);
      expect([view.scale, view.panX, view.panY]).toEqual([1, 30, 300]);
      expect(view.changed).toBe(true);
      const target = tapTarget(MONITOR, LAYOUT, view.toImage({ x: 130, y: 412.5 }), view.size);
      expect(target).toMatchObject({
        u: Math.round(RELATIVE_MAX / 4),
        v: Math.round(RELATIVE_MAX / 2),
      });
    });

    it('maps a touch to the same pixel after moving and zooming', () => {
      const view = framed();
      view.move(30, 300);
      const under = view.toImage({ x: 150, y: 400 });
      view.pinch(2, { x: 150, y: 400 }, 0, 0);
      view.move(-25, 60);
      const now = view.toImage({ x: 125, y: 460 });
      expect(now.x).toBeCloseTo(under.x, 9);
      expect(now.y).toBeCloseTo(under.y, 9);
    });

    it('tells the image from the empty part, before and after moving', () => {
      const view = framed();
      expect(view.contains({ x: 200, y: 100 })).toBe(true);
      expect(view.contains({ x: 200, y: 400 })).toBe(false);
      view.move(0, 300);
      expect(view.contains({ x: 200, y: 100 })).toBe(false);
      expect(view.contains({ x: 200, y: 400 })).toBe(true);
    });

    it('keeps a piece of the image inside the frame on every side, and how much is a parameter', () => {
      for (const keepVisiblePx of [DEFAULT_IMAGE_VIEW.keepVisiblePx, 40]) {
        const view = framed({ keepVisiblePx });
        view.move(9000, 9000);
        expect([view.panX, view.panY]).toEqual([400 - keepVisiblePx, 600 - keepVisiblePx]);
        view.move(-9000, -9000);
        expect([view.panX, view.panY]).toEqual([keepVisiblePx - 400, keepVisiblePx - 225]);
      }
    });

    it('an image that rests in the middle of the frame moves up to the same limits', () => {
      const view = new ImageView(400, 225, { keepVisiblePx: 80 });
      view.resize(400, 225, { left: -100, top: -50, width: 600, height: 325 });
      view.move(-9000, -9000);
      expect([view.panX, view.panY]).toEqual([-100 + 80 - 400, -50 + 80 - 225]);
      view.move(9000, 9000);
      expect([view.panX, view.panY]).toEqual([500 - 80, 275 - 80]);
    });

    it('a shorter frame holds the image inside, and the taller one gives its place back', () => {
      const view = framed();
      view.move(10, 400);
      expect(view.resize(400, 225, { ...FRAME, height: 225 })).toBe(true);
      expect([view.panX, view.panY]).toEqual([10, 225 - DEFAULT_IMAGE_VIEW.keepVisiblePx]);
      expect(view.resize(400, 225, FRAME)).toBe(true);
      expect([view.panX, view.panY]).toEqual([10, 400]);
    });

    it('a move made in the shorter frame replaces the old place', () => {
      const view = framed();
      view.move(0, 400);
      view.resize(400, 225, { ...FRAME, height: 225 });
      view.move(0, -100);
      view.resize(400, 225, FRAME);
      expect(view.panY).toBe(45);
    });

    it('reset brings both the zoom and the place back', () => {
      const view = framed();
      view.pinch(3, { x: 200, y: 100 }, 20, 200);
      view.reset();
      expect([view.scale, view.panX, view.panY, view.changed]).toEqual([1, 0, 0, false]);
    });
  });

  it('ignores a factor that is not a positive number', () => {
    const view = new ImageView(400, 225);
    view.pinch(Number.NaN, { x: 0, y: 0 }, 5, 5);
    view.pinch(-1, { x: 0, y: 0 }, 5, 5);
    expect(view.scale).toBe(1);
  });
});
