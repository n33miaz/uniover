/**
 * Ajuste do ícone ao azulejo: acha a margem do próprio ícone (a faixa transparente, ou a moldura de uma cor chapada,
 * que alguns apps desenham em volta) e diz quanto aparar para o desenho encher o azulejo. A análise é uma função pura
 * sobre pixels RGBA, sem DOM; a leitura do canvas e o cache em memória ficam no fim do arquivo.
 *
 * Princípio: nunca um desenho pequeno no meio do azulejo, e errar para o lado de não cortar o desenho. A faixa
 * transparente em volta não tem desenho nenhum: ela sai inteira (até `MAX_CLEAR_TRIM` do lado), e um ícone com muita
 * folga cresce até encher o azulejo. Já a moldura opaca é tinta: dela cada borda perde no máximo `MAX_TRIM` a mais, e
 * só o que é claramente margem. Um desenho solto sobre o transparente mantém uma folga própria (`FREE_FORM_KEEP`); uma placa
 * (o quadrado arredondado preto do CineVS) é aparada rente. Nada aqui escolhe cor de fundo: o que é transparente continua
 * transparente.
 *
 * O desenho (o que não é transparente nem a cor da placa) nunca é cortado. A moldura só sai quando o que está dentro dela é
 * claramente outra placa (`isInnerTile`); um logotipo sobre a placa fica como veio. E o quadrado do meio de uma imagem
 * comprida só vale quando os lados que ele deixa de fora são só placa (`fitLongImage`). Na dúvida, a imagem aparece inteira.
 */

import {
  Box,
  IconColor,
  Rgba,
  SOLID_ALPHA,
  differ,
  drawingBox,
  inkBox,
  near,
  ringOf,
  shrink,
} from './app-icon-pixels';

/** Fração do lado (0 a `MAX_CLEAR_TRIM + MAX_TRIM`) a aparar em cada borda. */
export interface EdgeTrim {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

export interface EdgeAnalysis {
  readonly trim: EdgeTrim;
  /** Não há tinta nenhuma (a imagem é toda transparente): o azulejo mostraria um quadrado vazio. */
  readonly blank?: boolean;
}

/** Quanto de moldura opaca cada lado pode perder (além da faixa transparente): uma margem comum, nunca o desenho. */
export const MAX_TRIM = 0.18;
/**
 * Quanto de faixa transparente cada lado pode perder. Não há desenho nela, então o teto é só para um pingo de tinta
 * não virar um borrão ampliado: o desenho que ocupa 20% do lado ainda cresce até encher o azulejo.
 */
export const MAX_CLEAR_TRIM = 0.4;

/** Pixels que sobram, no mínimo, em cada eixo depois dos dois cortes opostos: o miolo nunca zera. */
const MIN_KEPT_PIXELS = 2;
/** Folga que um desenho solto sobre o transparente mantém: as pontas de um logotipo não vão para o canto arredondado. */
const FREE_FORM_KEEP = 0.07;
/** O contorno do conteúdo é uma placa quando metade dele ao menos é opaca (os cantos arredondados são transparentes). */
const PLATE_OPAQUE_SHARE = 0.5;
/** Para tratar a borda como uma moldura de cor chapada, esta fração do contorno tem de ter a mesma cor. */
const FRAME_AGREE_SHARE = 0.9;
/** Uma moldura tem a mesma largura dos quatro lados, e o que ela cerca é quase um quadrado: a diferença máxima, do lado. */
const FRAME_UNEVEN = 0.05;
/** Os lados da placa de dentro são conferidos nesta parte do meio (os cantos podem ser arredondados)... */
const TILE_SIDE_SHARE = 0.6;
/** Uma placa cercada ocupa ao menos esta parte da caixa; menos é um desenho pequeno no meio da placa do ícone. */
const TILE_MIN_SHARE = 0.3;
/** ...e até esta profundidade: um desenho mais perto da borda do que isso ficaria sem folga depois do corte. */
const TILE_CLEAR = 0.06;
/** A folga entre o desenho e o corte de uma imagem comprida, em fração do lado menor. */
const CUT_CLEAR = 0.04;

const NO_TRIM: EdgeTrim = { left: 0, top: 0, right: 0, bottom: 0 };
const NOTHING: EdgeAnalysis = { trim: NO_TRIM };

/**
 * O que a moldura cerca é outra placa, e não um desenho sobre a placa do próprio ícone? Uma placa é cercada por igual, é
 * quase quadrada e tem os lados retos e lisos: no meio de cada lado, da borda até `TILE_CLEAR` para dentro, não há moldura
 * nem troca de cor. O contorno de um logotipo (cantos cortados, letras, pontas) falha em algum desses pontos.
 */
function isInnerTile(
  rgba: Rgba,
  width: number,
  box: Box,
  inner: Box,
  isFrame: (x: number, y: number) => boolean,
): boolean {
  const innerWidth = inner.x1 - inner.x0;
  const innerHeight = inner.y1 - inner.y0;
  const boxSide = Math.max(box.x1 - box.x0, box.y1 - box.y0);
  const slack = Math.max(1, FRAME_UNEVEN * boxSide);
  const gaps = [inner.x0 - box.x0, inner.y0 - box.y0, box.x1 - inner.x1, box.y1 - inner.y1];
  if (Math.max(...gaps) - Math.min(...gaps) > slack) return false;
  if (Math.abs(innerWidth - innerHeight) > slack) return false;
  if (Math.min(innerWidth, innerHeight) < TILE_MIN_SHARE * boxSide) return false;

  const depth = Math.ceil(TILE_CLEAR * Math.max(innerWidth, innerHeight));
  /** Uma fileira paralela ao lado, só a parte do meio: `point` diz onde fica cada pixel dela. */
  const plain = (length: number, point: (along: number) => readonly [number, number]) => {
    const from = Math.floor((length * (1 - TILE_SIDE_SHARE)) / 2);
    let previous = -1;
    for (let along = from; along < length - from; along++) {
      const [x, y] = point(along);
      const at = (y * width + x) * 4;
      if (isFrame(x, y) || (previous >= 0 && differ(rgba, previous, at))) return false;
      previous = at;
    }
    return true;
  };
  // A primeira fileira é a emenda (uma mistura da moldura com a placa): a conferência começa na segunda.
  for (let d = 1; d <= depth; d++) {
    if (
      !plain(innerWidth, (i) => [inner.x0 + i, inner.y0 + d]) ||
      !plain(innerWidth, (i) => [inner.x0 + i, inner.y1 - 1 - d]) ||
      !plain(innerHeight, (i) => [inner.x0 + d, inner.y0 + i]) ||
      !plain(innerHeight, (i) => [inner.x1 - 1 - d, inner.y0 + i])
    ) {
      return false;
    }
  }
  return true;
}

/**
 * A moldura de uma cor chapada: a placa que sobra depois de tirar as fileiras que são só dessa cor (ou transparentes).
 * `null` quando não há miolo (tudo é uma cor só) ou quando o miolo é um desenho: aí a cor não é uma moldura, é o próprio
 * fundo do ícone (um círculo verde solto numa placa preta), e cortá-la só ampliaria o desenho até as bordas.
 */
function frameInner(rgba: Rgba, width: number, box: Box, frame: IconColor): Box | null {
  const isFrame = (x: number, y: number) => {
    const at = (y * width + x) * 4;
    return rgba[at + 3] < SOLID_ALPHA || near(rgba, at, frame);
  };
  const inner = shrink(box, isFrame);
  return inner && isInnerTile(rgba, width, box, inner, isFrame) ? inner : null;
}

/**
 * O corte de um lado: a faixa transparente (`clear`, até `MAX_CLEAR_TRIM`) mais o que passa dela, que é moldura opaca
 * (até `MAX_TRIM`).
 */
const clampTrim = (value: number, clear: number) => {
  const free = Math.min(MAX_CLEAR_TRIM, Math.max(0, clear));
  return free + Math.min(MAX_TRIM, Math.max(0, value - Math.max(0, clear)));
};

/** Os dois cortes opostos nunca comem o lado inteiro: sobram ao menos `MIN_KEPT_PIXELS` pixels. */
function keepSpan(start: number, end: number, pixels: number): [number, number] {
  const room = 1 - MIN_KEPT_PIXELS / pixels;
  const total = start + end;
  return total <= room ? [start, end] : [(start * room) / total, (end * room) / total];
}

/**
 * Procura a margem do ícone em `rgba` (largura × altura × 4 bytes) e devolve quanto aparar de cada lado. Qualquer
 * entrada que não dê para ler com segurança (tamanho pequeno demais, buffer curto) não corta nada.
 */
export function analyzeIconEdges(rgba: Rgba, width: number, height: number): EdgeAnalysis {
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width < 4 ||
    height < 4 ||
    rgba.length < width * height * 4
  ) {
    return NOTHING;
  }
  const content = inkBox(rgba, width, height);
  if (!content) return { ...NOTHING, blank: true };
  const margins: EdgeTrim = {
    left: content.x0 / width,
    top: content.y0 / height,
    right: (width - content.x1) / width,
    bottom: (height - content.y1) / height,
  };

  const ring = ringOf(rgba, width, content);
  const plate = ring.opaqueShare >= PLATE_OPAQUE_SHARE && ring.color !== null;
  const keep = plate ? 0 : FREE_FORM_KEEP;
  let trim: EdgeTrim = {
    left: margins.left - keep,
    top: margins.top - keep,
    right: margins.right - keep,
    bottom: margins.bottom - keep,
  };

  // A moldura de cor chapada em volta de outra coisa (uma borda branca em volta de um quadrado colorido).
  if (plate && ring.agreeShare >= FRAME_AGREE_SHARE) {
    const inner = frameInner(rgba, width, content, ring.color!);
    if (inner) {
      // Um pixel a mais onde houve corte: o pixel da emenda é uma mistura da moldura com o miolo.
      const seam = (moved: boolean, size: number) => (moved ? 1 / size : 0);
      trim = {
        left: inner.x0 / width + seam(inner.x0 > content.x0, width),
        top: inner.y0 / height + seam(inner.y0 > content.y0, height),
        right: (width - inner.x1) / width + seam(inner.x1 < content.x1, width),
        bottom: (height - inner.y1) / height + seam(inner.y1 < content.y1, height),
      };
    }
  }

  const raw: EdgeTrim = {
    left: clampTrim(trim.left, margins.left - keep),
    top: clampTrim(trim.top, margins.top - keep),
    right: clampTrim(trim.right, margins.right - keep),
    bottom: clampTrim(trim.bottom, margins.bottom - keep),
  };
  const [left, right] = keepSpan(raw.left, raw.right, width);
  const [top, bottom] = keepSpan(raw.top, raw.bottom, height);
  return { trim: { left, top, right, bottom } };
}

/** O recorte como um quadrado, em frações do lado da imagem: é o que o `cover` do azulejo consegue mostrar. */
export interface IconCrop {
  readonly x: number;
  readonly y: number;
  readonly size: number;
}

/**
 * O recorte vira um quadrado (o azulejo é quadrado): o lado é o maior dos dois, centrado na caixa que sobrou e
 * empurrado para dentro da imagem se passasse da borda. Nunca corta mais do que a análise mandou.
 */
export function cropSquare(trim: EdgeTrim): IconCrop {
  const width = 1 - trim.left - trim.right;
  const height = 1 - trim.top - trim.bottom;
  const size = Math.min(1, Math.max(width, height));
  const place = (start: number, length: number) =>
    Math.min(1 - size, Math.max(0, start + length / 2 - size / 2));
  return { x: place(trim.left, width), y: place(trim.top, height), size };
}

/** O que o azulejo aplica, só em CSS: um `transform` sobre a imagem (já em `cover`). */
export interface IconFit {
  /** A imagem não tem tinta nenhuma: quem a mostra usa a inicial no lugar (nunca um azulejo vazio). */
  readonly blank: boolean;
  readonly crop: IconCrop;
  readonly transform: string | null;
  /** O recorte vale para a imagem inteira dentro do azulejo (`contain`), e não para o quadrado do meio (`cover`). */
  readonly contain: boolean;
}

const round3 = (value: number) => Math.round(value * 1000) / 1000;

function fitOfCrop(crop: IconCrop, blank: boolean, contain: boolean): IconFit {
  // Menos de meio por cento de corte não compensa mexer na imagem (e não deixa fio de reamostragem).
  const transform =
    crop.size > 0.995
      ? null
      : `scale(${round3(1 / crop.size)}) translate(${round3(-crop.x * 100)}%, ${round3(-crop.y * 100)}%)`;
  return { blank, crop, transform, contain };
}

export const iconFit = (analysis: EdgeAnalysis): IconFit =>
  fitOfCrop(cropSquare(analysis.trim), analysis.blank === true, false);

/** O lado menor do canvas de análise: pequeno de propósito, o custo é o mesmo em qualquer tamanho de ícone. */
export const ANALYSIS_SIDE = 64;
/** O lado maior para aqui, para uma imagem muito comprida não virar um canvas enorme. */
const MAX_ANALYSIS_SIDE = 4 * ANALYSIS_SIDE;

export interface IconPixels {
  readonly data: ArrayLike<number>;
  readonly width: number;
  readonly height: number;
}

/** O quadrado do meio da imagem: o que o `cover` do azulejo mostra. */
function middleSquare({ data, width, height }: IconPixels): IconPixels {
  const side = Math.min(width, height);
  const left = Math.floor((width - side) / 2);
  const top = Math.floor((height - side) / 2);
  const square = new Uint8ClampedArray(side * side * 4);
  for (let y = 0; y < side; y++) {
    for (let i = 0; i < side * 4; i++) {
      square[y * side * 4 + i] = data[((top + y) * width + left) * 4 + i];
    }
  }
  return { data: square, width: side, height: side };
}

/**
 * O ajuste de uma imagem que não é quadrada. O quadrado do meio enche o azulejo, e vale enquanto o que ele deixa de fora
 * é só placa ou nada. Senão a janela sai do meio e vai até o desenho; e o desenho que não cabe nela, ou que não está sobre
 * uma placa, aparece com a imagem inteira. Nesses dois casos as frações são do quadrado que cerca a imagem (`contain`).
 */
function fitLongImage(pixels: IconPixels): IconFit {
  const { data, width, height } = pixels;
  const analysis = analyzeIconEdges(data, width, height);
  const content = inkBox(data, width, height);
  if (!content) return fitOfCrop(cropSquare(NO_TRIM), analysis.blank === true, false);

  const side = Math.min(width, height);
  const long = Math.max(width, height);
  const clear = Math.ceil(CUT_CLEAR * side);
  const onPlate = ringOf(data, width, content).opaqueShare >= PLATE_OPAQUE_SHARE;
  const wide = width > height;
  const span = (box: Box) => (wide ? [box.x0, box.x1] : [box.y0, box.y1]);
  const start = Math.floor((long - side) / 2);
  const [plateFrom, plateTo] = span(content);
  // Uma placa que não cobre o quadrado do meio é, ela mesma, o que não se pode cortar.
  const covered = onPlate && plateFrom <= start && plateTo >= start + side;
  const drawing = covered ? drawingBox(data, width, content) : content;
  const [from, to] = drawing ? span(drawing) : [start + clear, start + side - clear];
  if (from >= start + clear && to <= start + side - clear) {
    const middle = middleSquare(pixels);
    return iconFit(analyzeIconEdges(middle.data, side, side));
  }

  if (covered && to - from + 2 * clear <= side) {
    const at = Math.min(plateTo - side, Math.max(plateFrom, (from + to - side) / 2));
    const across = (long - side) / 2 / long;
    const crop = { x: wide ? at / long : across, y: wide ? across : at / long, size: side / long };
    return fitOfCrop(crop, false, true);
  }

  const padX = (long - width) / 2;
  const padY = (long - height) / 2;
  const { trim } = analysis;
  const crop = cropSquare({
    left: (padX + trim.left * width) / long,
    top: (padY + trim.top * height) / long,
    right: (padX + trim.right * width) / long,
    bottom: (padY + trim.bottom * height) / long,
  });
  return fitOfCrop(crop, false, true);
}

/** Lê os pixels de uma imagem já carregada; `null` quando não dá (sem canvas, imagem vazia, leitura negada). */
export type IconPixelReader = (image: HTMLImageElement) => IconPixels | null;

/**
 * Desenha a imagem inteira num canvas pequeno, na proporção dela. Sem recorte de origem: um SVG que só tem `viewBox` tem um
 * tamanho natural inventado pelo navegador, e um recorte medido nele lê só um canto da imagem. Uma imagem em `data:` é da
 * mesma origem, então a leitura não é bloqueada.
 */
export const readIconPixels: IconPixelReader = (image) => {
  try {
    const sourceWidth = image.naturalWidth;
    const sourceHeight = image.naturalHeight;
    if (!(sourceWidth > 0 && sourceHeight > 0)) return null;
    const scale = ANALYSIS_SIDE / Math.min(sourceWidth, sourceHeight);
    const width = Math.min(MAX_ANALYSIS_SIDE, Math.round(sourceWidth * scale));
    const height = Math.min(MAX_ANALYSIS_SIDE, Math.round(sourceHeight * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) return null;
    context.imageSmoothingQuality = 'high';
    context.drawImage(image, 0, 0, width, height);
    const { data } = context.getImageData(0, 0, width, height);
    return { data, width, height };
  } catch {
    return null;
  }
};

/** O ajuste de uma imagem carregada, ou `null` quando não há como medir (o azulejo fica em `cover` simples). */
export function fitFromImage(
  image: HTMLImageElement,
  read: IconPixelReader = readIconPixels,
): IconFit | null {
  try {
    const pixels = read(image);
    if (!pixels) return null;
    if (pixels.width !== pixels.height) return fitLongImage(pixels);
    return iconFit(analyzeIconEdges(pixels.data, pixels.width, pixels.height));
  } catch {
    return null;
  }
}

/** Quantos ajustes ficam guardados: a lista de apps de uma TV cabe com folga, e o teto impede o crescimento sem fim. */
const CACHE_LIMIT = 256;
const cache = new Map<string, IconFit | null>();

/** O ajuste já medido de um ícone (`null` se a medida falhou), ou `undefined` se ainda não foi medido. */
export const cachedIconFit = (uri: string): IconFit | null | undefined => cache.get(uri);

export function rememberIconFit(uri: string, fit: IconFit | null): void {
  if (!cache.has(uri) && cache.size >= CACHE_LIMIT) {
    cache.delete(cache.keys().next().value as string);
  }
  cache.set(uri, fit);
}

/** Esvazia o cache (para os testes não vazarem um ao outro). */
export const resetIconFitCache = (): void => cache.clear();
