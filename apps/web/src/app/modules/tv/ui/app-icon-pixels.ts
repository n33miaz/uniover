/**
 * Leitura de pixels RGBA do ícone: a caixa do que é tinta, a do desenho sobre uma placa, o contorno e a comparação de
 * cores. Funções puras, sem DOM; quem decide o corte é o `app-icon-fit`.
 */

export interface IconColor {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

/** Acima disto um pixel conta como tinta; abaixo, como transparente (a sombra suave de um ícone fica de fora). */
export const SOLID_ALPHA = 128;
/** Diferença máxima por canal para duas cores valerem como a mesma (absorve o ruído da compressão). */
const COLOR_TOLERANCE = 18;
/** Numa fileira de margem, até esta fração dos pixels pode ser "sujeira" (um pixel isolado não segura o corte). */
const STRAY_SHARE = 0.02;
/** Tantas fileiras seguidas com um pixel de tinta já são uma ponta do desenho, e não sujeira. */
const TIP_ROWS = 3;
/** Uma tinta translúcida e clara (não uma sombra) é desenho a partir deste alfa e desta claridade... */
const PALE_ALPHA = 64;
const PALE_LIGHT = 128;
/** ...quando passa do contorno opaco por mais do que isto; menos é só a borda suavizada dele. */
const PALE_MIN_PIXELS = 2;

export interface Box {
  readonly x0: number;
  readonly y0: number;
  /** Exclusivos. */
  readonly x1: number;
  readonly y1: number;
}

export type Rgba = ArrayLike<number>;

/**
 * Quantas fileiras da ponta são só fundo, das `length` que `strayIn` sabe contar. Um pixel isolado não segura a conta, mas
 * uma sequência deles (a ponta fina de um desenho) segura, e o que vem colado ao desenho é dele.
 */
function backgroundRows(length: number, allowed: number, strayIn: (row: number) => number): number {
  let run = 0;
  for (let row = 0; row < length; row++) {
    const stray = strayIn(row);
    if (stray > allowed) return row - run;
    run = stray > 0 ? run + 1 : 0;
    if (run >= TIP_ROWS) return row + 1 - run;
  }
  return length;
}

/** Encolhe a caixa enquanto a fileira (ou coluna) da ponta for só fundo; `null` se nada sobra. */
export function shrink(box: Box, isBackground: (x: number, y: number) => boolean): Box | null {
  let { x0, y0, x1, y1 } = box;
  const strayInRow = (y: number) => {
    let stray = 0;
    for (let x = x0; x < x1; x++) if (!isBackground(x, y)) stray++;
    return stray;
  };
  const strayInColumn = (x: number) => {
    let stray = 0;
    for (let y = y0; y < y1; y++) if (!isBackground(x, y)) stray++;
    return stray;
  };
  const acrossRow = Math.floor((x1 - x0) * STRAY_SHARE);
  y0 += backgroundRows(y1 - y0, acrossRow, (row) => strayInRow(y0 + row));
  if (y0 >= y1) return null;
  y1 -= backgroundRows(y1 - y0, acrossRow, (row) => strayInRow(y1 - 1 - row));
  const acrossColumn = Math.floor((y1 - y0) * STRAY_SHARE);
  x0 += backgroundRows(x1 - x0, acrossColumn, (row) => strayInColumn(x0 + row));
  if (x0 >= x1) return null;
  x1 -= backgroundRows(x1 - x0, acrossColumn, (row) => strayInColumn(x1 - 1 - row));
  return { x0, y0, x1, y1 };
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[sorted.length >> 1];
}

export const near = (rgba: Rgba, at: number, color: IconColor) =>
  Math.abs(rgba[at] - color.r) <= COLOR_TOLERANCE &&
  Math.abs(rgba[at + 1] - color.g) <= COLOR_TOLERANCE &&
  Math.abs(rgba[at + 2] - color.b) <= COLOR_TOLERANCE;

/** Dois pixels de cores diferentes (além do ruído). */
export const differ = (rgba: Rgba, a: number, b: number) =>
  Math.abs(rgba[a] - rgba[b]) > COLOR_TOLERANCE ||
  Math.abs(rgba[a + 1] - rgba[b + 1]) > COLOR_TOLERANCE ||
  Math.abs(rgba[a + 2] - rgba[b + 2]) > COLOR_TOLERANCE;

/**
 * A caixa do que é tinta: tudo o que está fora dela é transparente ou sombra. Uma parte clara e translúcida do desenho
 * conta quando passa bem do que é opaco.
 */
export function inkBox(rgba: Rgba, width: number, height: number): Box | null {
  const whole: Box = { x0: 0, y0: 0, x1: width, y1: height };
  const solid = (at: number) => rgba[at + 3] >= SOLID_ALPHA;
  const pale = (at: number) =>
    rgba[at + 3] >= PALE_ALPHA && Math.max(rgba[at], rgba[at + 1], rgba[at + 2]) >= PALE_LIGHT;
  const opaque = shrink(whole, (x, y) => !solid((y * width + x) * 4));
  const all = shrink(whole, (x, y) => {
    const at = (y * width + x) * 4;
    return !solid(at) && !pale(at);
  });
  if (!opaque || !all) return opaque ?? all;
  const beyond = Math.max(
    opaque.x0 - all.x0,
    opaque.y0 - all.y0,
    all.x1 - opaque.x1,
    all.y1 - opaque.y1,
  );
  return beyond > PALE_MIN_PIXELS ? all : opaque;
}

interface Ring {
  /** Parte do contorno que é tinta (opaca). */
  readonly opaqueShare: number;
  /** A cor mediana da tinta do contorno, e que parte dela concorda com essa cor. */
  readonly color: IconColor | null;
  readonly agreeShare: number;
}

/** O contorno de um pixel de espessura da caixa. */
export function ringOf(rgba: Rgba, width: number, box: Box): Ring {
  const at = (x: number, y: number) => (y * width + x) * 4;
  const spots: number[] = [];
  for (let x = box.x0; x < box.x1; x++) spots.push(at(x, box.y0), at(x, box.y1 - 1));
  for (let y = box.y0 + 1; y < box.y1 - 1; y++) spots.push(at(box.x0, y), at(box.x1 - 1, y));
  const opaque = spots.filter((i) => rgba[i + 3] >= SOLID_ALPHA);
  if (spots.length === 0 || opaque.length === 0) {
    return { opaqueShare: 0, color: null, agreeShare: 0 };
  }
  const color: IconColor = {
    r: median(opaque.map((i) => rgba[i])),
    g: median(opaque.map((i) => rgba[i + 1])),
    b: median(opaque.map((i) => rgba[i + 2])),
  };
  const agreeing = opaque.filter((i) => near(rgba, i, color)).length;
  return {
    opaqueShare: opaque.length / spots.length,
    color,
    agreeShare: agreeing / opaque.length,
  };
}

/** A caixa das trocas de cor entre pixels opacos vizinhos: o desenho sobre uma placa, lisa ou em degradê. */
export function drawingBox(rgba: Rgba, width: number, box: Box): Box | null {
  const at = (x: number, y: number) => (y * width + x) * 4;
  const opaque = (i: number) => rgba[i + 3] >= SOLID_ALPHA;
  let { x0, y0, x1, y1 } = { x0: box.x1, y0: box.y1, x1: box.x0, y1: box.y0 };
  for (let y = box.y0; y < box.y1; y++) {
    for (let x = box.x0; x < box.x1; x++) {
      const here = at(x, y);
      if (!opaque(here)) continue;
      const changes = (next: number) => opaque(next) && differ(rgba, here, next);
      const right = x + 1 < box.x1 && changes(at(x + 1, y));
      const below = y + 1 < box.y1 && changes(at(x, y + 1));
      if (!right && !below) continue;
      x0 = Math.min(x0, x);
      y0 = Math.min(y0, y);
      x1 = Math.max(x1, right ? x + 2 : x + 1);
      y1 = Math.max(y1, below ? y + 2 : y + 1);
    }
  }
  return x1 > x0 ? { x0, y0, x1, y1 } : null;
}
