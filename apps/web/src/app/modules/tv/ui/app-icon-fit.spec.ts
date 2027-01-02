import {
  ANALYSIS_SIDE,
  IconFit,
  MAX_CLEAR_TRIM,
  MAX_TRIM,
  analyzeIconEdges,
  cachedIconFit,
  cropSquare,
  fitFromImage,
  iconFit,
  readIconPixels,
  rememberIconFit,
  resetIconFitCache,
} from './app-icon-fit';

type Rgba = readonly [number, number, number, number];

const CLEAR: Rgba = [0, 0, 0, 0];
const WHITE: Rgba = [255, 255, 255, 255];
const BLACK: Rgba = [18, 18, 18, 255];
const BLUE: Rgba = [30, 120, 200, 255];
const AMBER: Rgba = [224, 160, 48, 255];
const GREEN: Rgba = [30, 215, 96, 255];

/** Monta um RGBA `size` × `size` pixel a pixel; `paint` devolve a cor do pixel (x, y). */
function pixels(size: number, paint: (x: number, y: number) => Rgba, height = size) {
  const data = new Uint8ClampedArray(size * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < size; x++) data.set(paint(x, y), (y * size + x) * 4);
  }
  return data;
}

const inside = (v: number, from: number, to: number) => v >= from && v < to;

/** Uma placa opaca que começa a `margin` pixels da borda, sobre `around`. */
const plateOn = (around: Rgba, plate: Rgba, margin: number, size = 64) =>
  pixels(size, (x, y) =>
    inside(x, margin, size - margin) && inside(y, margin, size - margin) ? plate : around,
  );

describe('analyzeIconEdges', () => {
  it('trims a transparent margin down to the plate', () => {
    const result = analyzeIconEdges(plateOn(CLEAR, BLACK, 8), 64, 64);
    for (const side of [result.trim.left, result.trim.top, result.trim.right, result.trim.bottom]) {
      expect(side).toBeCloseTo(8 / 64, 5);
    }
  });

  it('does not let a soft shadow around the plate (low alpha) widen the box', () => {
    const shadow: Rgba = [12, 12, 12, 60];
    const data = pixels(64, (x, y) => {
      if (inside(x, 10, 54) && inside(y, 10, 54)) return BLACK;
      return inside(x, 6, 58) && inside(y, 6, 62) ? shadow : CLEAR;
    });
    const result = analyzeIconEdges(data, 64, 64);
    expect(result.trim.left).toBeCloseTo(10 / 64, 5);
    expect(result.trim.top).toBeCloseTo(10 / 64, 5);
    expect(result.trim.bottom).toBeCloseTo(10 / 64, 5);
  });

  it('trims a white margin around a colored plate (and one more pixel for the blended seam)', () => {
    const result = analyzeIconEdges(plateOn(WHITE, BLUE, 6), 64, 64);
    for (const side of [result.trim.left, result.trim.top, result.trim.right, result.trim.bottom]) {
      expect(side).toBeCloseTo(7 / 64, 5);
    }
  });

  it('trims a margin of any flat color, not only white', () => {
    const result = analyzeIconEdges(plateOn(AMBER, BLACK, 5), 64, 64);
    expect(result.trim.left).toBeCloseTo(6 / 64, 5);
    expect(result.trim.bottom).toBeCloseTo(6 / 64, 5);
  });

  it('trims each side by its own margin', () => {
    const data = pixels(64, (x, y) => (inside(x, 4, 58) && inside(y, 10, 56) ? BLACK : CLEAR));
    const { trim } = analyzeIconEdges(data, 64, 64);
    expect(trim.left).toBeCloseTo(4 / 64, 5);
    expect(trim.right).toBeCloseTo(6 / 64, 5);
    expect(trim.top).toBeCloseTo(10 / 64, 5);
    expect(trim.bottom).toBeCloseTo(8 / 64, 5);
  });

  it('trims nothing from a full-bleed icon', () => {
    const data = pixels(64, (x, y) => [40 + x, 90, 160 - y, 255]);
    const result = analyzeIconEdges(data, 64, 64);
    expect(result.trim).toEqual({ left: 0, top: 0, right: 0, bottom: 0 });
  });

  it('keeps a plate whose flat color is its own background (a logo floating on a black plate)', () => {
    const data = pixels(64, (x, y) => (Math.hypot(x - 32, y - 32) < 20 ? GREEN : BLACK));
    const result = analyzeIconEdges(data, 64, 64);
    expect(result.trim).toEqual({ left: 0, top: 0, right: 0, bottom: 0 });
  });

  it('keeps the black plate of an icon that also has a transparent margin and a logo inside', () => {
    const data = pixels(64, (x, y) => {
      if (!inside(x, 6, 58) || !inside(y, 6, 58)) return CLEAR;
      return Math.hypot(x - 32, y - 32) < 12 ? BLUE : BLACK;
    });
    const result = analyzeIconEdges(data, 64, 64);
    expect(result.trim.left).toBeCloseTo(6 / 64, 5);
    expect(result.trim.top).toBeCloseTo(6 / 64, 5);
  });

  it('trims the corners of a rounded plate like a plate (the transparent corners do not make it free-form)', () => {
    const radius = 12;
    const data = pixels(64, (x, y) => {
      if (!inside(x, 6, 58) || !inside(y, 6, 58)) return CLEAR;
      const dx = Math.max(6 + radius - x, x - (57 - radius), 0);
      const dy = Math.max(6 + radius - y, y - (57 - radius), 0);
      return Math.hypot(dx, dy) > radius ? CLEAR : BLACK;
    });
    const result = analyzeIconEdges(data, 64, 64);
    expect(result.trim.left).toBeCloseTo(6 / 64, 5);
  });

  it('keeps a breathing room around a free-form drawing on a transparent background', () => {
    const ring = pixels(64, (x, y) => {
      const d = Math.hypot(x - 32, y - 32);
      return d > 18 && d < 26 ? BLUE : CLEAR;
    });
    const result = analyzeIconEdges(ring, 64, 64);
    // A margem é de 6 px (9,4%): sobra a folga de 7%, só o resto é aparado.
    expect(result.trim.left).toBeGreaterThan(0);
    expect(result.trim.left).toBeLessThan(0.05);
  });

  it('chooses no background color, whatever the drawing is', () => {
    const light = pixels(64, (x, y) => (Math.hypot(x - 32, y - 32) < 16 ? WHITE : CLEAR));
    for (const data of [light, plateOn(CLEAR, BLACK, 8), plateOn(WHITE, BLUE, 6)]) {
      const analysis = analyzeIconEdges(data, 64, 64);
      expect(analysis).not.toHaveProperty('background');
      expect(iconFit(analysis)).not.toHaveProperty('background');
    }
  });

  it('does not trim the side where a free-form drawing touches the border', () => {
    const data = pixels(64, (x, y) =>
      Math.hypot(x - 32, y - 28) < 20 || (inside(x, 28, 36) && y < 10) ? BLUE : CLEAR,
    );
    const { trim } = analyzeIconEdges(data, 64, 64);
    expect(trim.top).toBe(0);
  });

  it('does not trim a drawing that touches the border of a flat-colored icon', () => {
    const data = pixels(64, (x, y) => {
      if (x < 6 && inside(y, 20, 40)) return BLUE;
      return inside(x, 6, 58) && inside(y, 6, 58) ? BLACK : WHITE;
    });
    const { trim } = analyzeIconEdges(data, 64, 64);
    expect(trim.left).toBe(0);
  });

  it('takes a wide transparent margin away entirely, so a small plate fills the tile', () => {
    // Antes parava em 18% por lado e a placa virava um quadrado pequeno no centro.
    const result = analyzeIconEdges(plateOn(CLEAR, BLACK, 20), 64, 64);
    for (const side of [result.trim.left, result.trim.top, result.trim.right, result.trim.bottom]) {
      expect(side).toBeCloseTo(20 / 64, 5);
    }
    expect(cropSquare(result.trim).size).toBeCloseTo(24 / 64, 5);
  });

  it('does not blow a speck of paint up past the transparent limit', () => {
    const result = analyzeIconEdges(plateOn(CLEAR, BLACK, 28), 64, 64);
    expect(MAX_CLEAR_TRIM).toBe(0.4);
    expect(result.trim.left).toBeCloseTo(MAX_CLEAR_TRIM, 5);
    expect(result.trim.top).toBeCloseTo(MAX_CLEAR_TRIM, 5);
  });

  it('still takes at most the frame limit from an opaque frame', () => {
    expect(MAX_TRIM).toBe(0.18);
    const flat = analyzeIconEdges(plateOn(WHITE, BLUE, 22), 64, 64);
    expect(flat.trim.left).toBeCloseTo(MAX_TRIM, 5);
    expect(flat.trim.bottom).toBeCloseTo(MAX_TRIM, 5);
  });

  it('trims the margin of an icon that is not square (as long as the buffer says so)', () => {
    const data = pixels(64, (x, y) => (inside(x, 4, 60) && inside(y, 8, 24) ? BLUE : CLEAR), 36);
    const { trim } = analyzeIconEdges(data, 64, 36);
    expect(trim.left).toBeCloseTo(4 / 64, 5);
    // A margem de cima é só transparente: sai inteira.
    expect(trim.top).toBeCloseTo(8 / 36, 5);
  });

  it('is not fooled by a stray pixel in the margin', () => {
    const data = plateOn(CLEAR, BLACK, 8);
    data.set(BLACK, (2 * 64 + 30) * 4);
    const { trim } = analyzeIconEdges(data, 64, 64);
    expect(trim.top).toBeCloseTo(8 / 64, 5);
  });

  it('absorbs mild noise in a flat margin and gives up on heavy noise', () => {
    let seed = 7;
    const noise = (amount: number) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return Math.round(((seed >>> 8) / 2 ** 24 - 0.5) * 2 * amount);
    };
    const noisy = (amount: number) =>
      pixels(64, (x, y) => {
        if (inside(x, 8, 56) && inside(y, 8, 56)) return BLUE;
        return [255 + Math.min(0, noise(amount)), 255 + Math.min(0, noise(amount)), 255, 255];
      });
    expect(analyzeIconEdges(noisy(8), 64, 64).trim.left).toBeGreaterThan(0.1);
    expect(analyzeIconEdges(noisy(120), 64, 64).trim).toEqual({
      left: 0,
      top: 0,
      right: 0,
      bottom: 0,
    });
  });

  it('trims nothing from an image of a single color, opaque or transparent', () => {
    for (const color of [WHITE, BLACK, CLEAR]) {
      const result = analyzeIconEdges(
        pixels(32, () => color),
        32,
        32,
      );
      expect(result.trim).toEqual({ left: 0, top: 0, right: 0, bottom: 0 });
    }
  });

  it('says an image with no ink at all is blank, and an image with any drawing is not', () => {
    const clear = analyzeIconEdges(
      pixels(32, () => CLEAR),
      32,
      32,
    );
    expect(clear.blank).toBe(true);
    expect(iconFit(clear).blank).toBe(true);
    const drawn = analyzeIconEdges(
      pixels(32, () => WHITE),
      32,
      32,
    );
    expect(drawn.blank).not.toBe(true);
    expect(iconFit(drawn).blank).toBe(false);
  });

  it('refuses what it cannot read safely: tiny images, a short buffer and sizes that are not whole numbers', () => {
    const nothing = { trim: { left: 0, top: 0, right: 0, bottom: 0 } };
    expect(analyzeIconEdges(new Uint8ClampedArray([1, 2, 3, 255]), 1, 1)).toEqual(nothing);
    expect(analyzeIconEdges(new Uint8ClampedArray(3 * 3 * 4), 3, 3)).toEqual(nothing);
    expect(analyzeIconEdges(new Uint8ClampedArray(10), 8, 8)).toEqual(nothing);
    expect(analyzeIconEdges(new Uint8ClampedArray(64 * 4), 8.5, 8)).toEqual(nothing);
    expect(analyzeIconEdges(new Uint8ClampedArray(0), 0, 0)).toEqual(nothing);
  });
});

describe('cropSquare', () => {
  it('is the whole image when nothing is trimmed', () => {
    expect(cropSquare({ left: 0, top: 0, right: 0, bottom: 0 })).toEqual({ x: 0, y: 0, size: 1 });
  });

  it('takes the larger side of the box that is left, centered on it', () => {
    const crop = cropSquare({ left: 0.1, top: 0.1, right: 0.1, bottom: 0.14 });
    expect(crop.size).toBeCloseTo(0.8, 5);
    expect(crop.x).toBeCloseTo(0.1, 5);
    expect(crop.y).toBeCloseTo(0.08, 5);
  });

  it('keeps the square inside the image when the box is off to one side', () => {
    const crop = cropSquare({ left: 0, top: 0.4, right: 0.5, bottom: 0.4 });
    expect(crop.x).toBeGreaterThanOrEqual(0);
    expect(crop.x + crop.size).toBeLessThanOrEqual(1 + 1e-9);
    expect(crop.y + crop.size).toBeLessThanOrEqual(1 + 1e-9);
    expect(crop.size).toBeCloseTo(0.5, 5);
  });

  it('stops at the right edge when centering a tall box would pass it', () => {
    // Centrado, o quadrado de 0.6 começaria em x = 0.45 e acabaria em 1.05.
    const crop = cropSquare({ left: 0.5, top: 0.1, right: 0, bottom: 0.3 });
    expect(crop.size).toBeCloseTo(0.6, 5);
    expect(crop.x).toBeCloseTo(0.4, 5);
    expect(crop.y).toBeCloseTo(0.1, 5);
  });
});

describe('iconFit', () => {
  it('turns the crop into one scale and one translation from the top-left corner', () => {
    const fit = iconFit({
      trim: { left: 0.1, top: 0.1, right: 0.1, bottom: 0.1 },
    });
    expect(fit.transform).toBe('scale(1.25) translate(-10%, -10%)');
  });

  it('leaves the image alone when there is next to nothing to trim', () => {
    const fit = iconFit({ trim: { left: 0, top: 0.002, right: 0, bottom: 0 } });
    expect(fit.transform).toBeNull();
  });
});

describe('combined trim on a frame around a tiny core', () => {
  it('always leaves at least two pixels per axis, so the crop is never empty', () => {
    const data = pixels(64, (x, y) => {
      if (inside(x, 31, 33) && inside(y, 31, 33)) return BLACK;
      return inside(x, 24, 40) && inside(y, 24, 40) ? WHITE : CLEAR;
    });
    const result = analyzeIconEdges(data, 64, 64);
    expect(1 - result.trim.left - result.trim.right).toBeGreaterThanOrEqual(2 / 64 - 1e-9);
    expect(1 - result.trim.top - result.trim.bottom).toBeGreaterThanOrEqual(2 / 64 - 1e-9);
    const crop = cropSquare(result.trim);
    expect(crop.size).toBeGreaterThan(0);
    const fit = iconFit(result);
    expect(fit.transform).not.toContain('Infinity');
    expect(fit.transform).not.toContain('NaN');
  });
});

describe('reading the pixels of an image', () => {
  const image = (width: number, height: number) =>
    ({ naturalWidth: width, naturalHeight: height }) as HTMLImageElement;

  afterEach(() => vi.restoreAllMocks());

  it('draws the whole image in its own proportion, with no source rectangle', () => {
    // Um SVG sem largura nem altura tem um tamanho natural inventado: um recorte de origem nele lê o lugar errado.
    const drawImage = vi.fn();
    const getImageData = vi.fn((_x: number, _y: number, width: number, height: number) => ({
      data: new Uint8ClampedArray(width * height * 4),
    }));
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage,
      getImageData,
      imageSmoothingQuality: 'low',
    } as unknown as CanvasRenderingContext2D);
    expect(readIconPixels(image(150, 150))).toMatchObject({ width: 64, height: 64 });
    expect(readIconPixels(image(320, 180))).toMatchObject({ width: 114, height: 64 });
    expect(readIconPixels(image(90, 180))).toMatchObject({ width: 64, height: 128 });
    expect(drawImage.mock.calls.map((args) => args.slice(1))).toEqual([
      [0, 0, ANALYSIS_SIDE, ANALYSIS_SIDE],
      [0, 0, 114, ANALYSIS_SIDE],
      [0, 0, ANALYSIS_SIDE, 128],
    ]);
  });

  it('gives up quietly: no canvas, an empty image or a refused read', () => {
    const spy = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    expect(readIconPixels(image(96, 96))).toBeNull();
    expect(readIconPixels(image(0, 0))).toBeNull();
    spy.mockReturnValue({
      drawImage: vi.fn(),
      getImageData: () => {
        throw new Error('tainted');
      },
    } as unknown as CanvasRenderingContext2D);
    expect(readIconPixels(image(96, 96))).toBeNull();
  });

  it('turns pixels into a fit, and into nothing when the reader fails or throws', () => {
    const data = plateOn(CLEAR, BLACK, 8);
    const fit = fitFromImage(image(96, 96), () => ({ data, width: 64, height: 64 }));
    expect(fit?.transform).toBe('scale(1.333) translate(-12.5%, -12.5%)');
    expect(fitFromImage(image(96, 96), () => null)).toBeNull();
    expect(
      fitFromImage(image(96, 96), () => {
        throw new Error('boom');
      }),
    ).toBeNull();
  });
});

describe('the in-memory cache', () => {
  beforeEach(() => resetIconFitCache());

  it('tells a measured icon, a failed measure and an icon never seen apart', () => {
    expect(cachedIconFit('a')).toBeUndefined();
    rememberIconFit('a', null);
    expect(cachedIconFit('a')).toBeNull();
    const fit = iconFit({
      trim: { left: 0.1, top: 0.1, right: 0.1, bottom: 0.1 },
    });
    rememberIconFit('b', fit);
    expect(cachedIconFit('b')).toBe(fit);
  });

  it('is bounded: the oldest entry leaves first', () => {
    for (let index = 0; index < 300; index++) rememberIconFit(`icon-${index}`, null);
    expect(cachedIconFit('icon-0')).toBeUndefined();
    expect(cachedIconFit('icon-43')).toBeUndefined();
    expect(cachedIconFit('icon-44')).toBeNull();
    expect(cachedIconFit('icon-299')).toBeNull();
  });
});

/** Uma placa arredondada de uma cor, de ponta a ponta, com um desenho por cima (`null` onde ele não pinta). */
const plateWith =
  (plate: Rgba, draw: (x: number, y: number) => Rgba | null, width = 64, height = 64) =>
  (x: number, y: number): Rgba => {
    const radius = Math.min(width, height) * 0.19;
    const dx = Math.max(radius - x, x - (width - 1 - radius), 0);
    const dy = Math.max(radius - y, y - (height - 1 - radius), 0);
    return Math.hypot(dx, dy) > radius ? CLEAR : (draw(x, y) ?? plate);
  };

const globe = (cx: number, cy: number, radius: number) => (x: number, y: number) => {
  const d = Math.hypot(x - cx, y - cy);
  const line = d > radius - 3 || Math.abs(x - cx) < 1.5 || Math.abs(y - cy) < 1.5;
  return d < radius && line ? WHITE : null;
};

/** Um logotipo preto com miolo branco, um canto cortado e uma ponta embaixo: quase um quadrado, mas não uma placa. */
const badge = (x0: number, y0: number, side: number) => (x: number, y: number) => {
  const u = (x - x0) / side;
  const v = (y - y0) / side;
  if (u < 0 || u >= 1 || v < 0 || v >= 1 || u + v < 0.2) return null;
  if (v > 0.8 && (u < 0.25 || u > 0.5)) return null;
  return u > 0.15 && u < 0.88 && v > 0.12 && v < 0.6 ? WHITE : BLACK;
};

const blocks = (x0: number, y0: number, width: number, height: number) => (x: number, y: number) =>
  inside(x, x0, x0 + width) && inside(y, y0, y0 + height)
    ? (Math.floor((x - x0) / 6) + Math.floor((y - y0) / 6)) % 2
      ? BLACK
      : WHITE
    : null;

const disc = (cx: number, cy: number, radius: number) => (x: number, y: number) =>
  Math.hypot(x - cx, y - cy) < radius ? WHITE : null;

const fitOf = (width: number, height: number, paint: (x: number, y: number) => Rgba) =>
  fitFromImage({} as HTMLImageElement, () => ({
    data: pixels(width, paint, height),
    width,
    height,
  }))!;

/** A janela que o azulejo mostra, em pixels da imagem: em `cover` ela parte do quadrado do meio; em `contain`, do todo. */
function shownWindow(fit: IconFit, width: number, height: number) {
  const base = fit.contain ? Math.max(width, height) : Math.min(width, height);
  const x = (width - base) / 2 + fit.crop.x * base;
  const y = (height - base) / 2 + fit.crop.y * base;
  const side = fit.crop.size * base;
  return { x0: x, y0: y, x1: x + side, y1: y + side, side };
}

describe('the drawing is never cropped by the tile', () => {
  const PURPLE: Rgba = [145, 70, 255, 255];

  for (const [name, draw] of [
    ['a globe in the middle', globe(32, 32, 18)],
    ['a globe off centre', globe(42, 40, 14)],
    ['a globe near one edge', globe(20, 32, 16)],
    ['a small drawing', globe(32, 32, 6)],
    ['a badge that is almost a square', badge(11, 11, 42)],
    ['a badge off centre', badge(8, 14, 42)],
    ['a badge of blocks of two colors', blocks(11, 11, 42, 42)],
    ['a wide wordmark', blocks(6, 22, 52, 20)],
    ['a tall mark', blocks(24, 7, 18, 50)],
  ] as const) {
    it(`shows a flat plate whole: ${name}`, () => {
      for (const plate of [BLUE, PURPLE]) {
        expect(fitOf(64, 64, plateWith(plate, draw)).transform).toBeNull();
      }
    });
  }

  it('takes away only the transparent margin around a plate with a badge', () => {
    const inner = plateWith(PURPLE, badge(8, 8, 28), 44, 44);
    const fit = fitOf(64, 64, (x, y) =>
      inside(x, 10, 54) && inside(y, 10, 54) ? inner(x - 10, y - 10) : CLEAR,
    );
    expect(shownWindow(fit, 64, 64)).toMatchObject({ x0: 10, y0: 10, x1: 54, y1: 54 });
  });

  it('still trims an even frame around a real tile, even one with a gradient', () => {
    const fit = fitOf(64, 64, (x, y) =>
      inside(x, 6, 58) && inside(y, 6, 58) ? [40 + x, 60 + y, 140, 255] : WHITE,
    );
    expect(fit.crop.x).toBeCloseTo(7 / 64, 5);
    expect(fit.crop.size).toBeCloseTo(50 / 64, 5);
  });

  it('keeps a thin tip that sticks out of a free-form drawing', () => {
    const fit = fitOf(64, 64, (x, y) =>
      Math.hypot(x - 32, y - 40) < 14 || (x === 32 && inside(y, 10, 30)) ? BLUE : CLEAR,
    );
    expect(shownWindow(fit, 64, 64).y0).toBeLessThanOrEqual(10);
  });

  it('keeps a pale translucent part of the drawing, which is not a shadow', () => {
    const fit = fitOf(64, 64, (x, y) => {
      const d = Math.hypot(x - 32, y - 32);
      return d < 10 ? BLUE : d < 28 ? [200, 220, 255, 100] : CLEAR;
    });
    expect(shownWindow(fit, 64, 64).x0).toBeLessThanOrEqual(5);
  });

  for (const [width, height] of [
    [114, 64],
    [64, 114],
  ] as const) {
    const wide = width > height;
    const along = (x: number, y: number) => (wide ? x : y);
    const size = `${width}x${height}`;

    it(`fills the tile when the sides hold only the plate (${size})`, () => {
      const fit = fitOf(
        width,
        height,
        plateWith(BLUE, globe(width / 2, height / 2, 18), width, height),
      );
      expect(fit.contain).toBe(false);
      expect(fit.transform).toBeNull();
    });

    it(`moves the window to a drawing that is off centre (${size})`, () => {
      const [cx, cy] = wide ? [88, 32] : [32, 88];
      const fit = fitOf(width, height, plateWith(BLUE, globe(cx, cy, 16), width, height));
      const view = shownWindow(fit, width, height);
      expect(fit.contain).toBe(true);
      expect(view.side).toBeCloseTo(64, 5);
      expect(along(view.x0, view.y0)).toBeLessThanOrEqual(88 - 16 - 2);
      expect(along(view.x1, view.y1)).toBeGreaterThanOrEqual(88 + 16 + 2);
      expect(along(view.x1, view.y1)).toBeLessThanOrEqual(114 + 1e-9);
    });

    it(`shows the image whole when the drawing is longer than the tile (${size})`, () => {
      const long = (x: number, y: number) =>
        inside(along(x, y), 8, 106) && inside(wide ? y : x, 24, 40) ? WHITE : null;
      const view = shownWindow(
        fitOf(width, height, plateWith(BLUE, long, width, height)),
        width,
        height,
      );
      expect(along(view.x0, view.y0)).toBeLessThanOrEqual(0);
      expect(along(view.x1, view.y1)).toBeGreaterThanOrEqual(114);
    });

    it(`keeps a loose drawing whole, with a wide transparent margin (${size})`, () => {
      const draw = wide ? disc(92, 32, 12) : disc(32, 92, 12);
      const view = shownWindow(
        fitOf(width, height, (x, y) => draw(x, y) ?? CLEAR),
        width,
        height,
      );
      expect(along(view.x0, view.y0)).toBeLessThan(80);
      expect(along(view.x1, view.y1)).toBeGreaterThan(104);
      expect(view.side).toBeLessThan(114);
    });
  }
});
