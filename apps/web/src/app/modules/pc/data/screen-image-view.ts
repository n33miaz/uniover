/** Um ponto em pixels do quadro mostrado na tela do celular (origem no canto de cima à esquerda). */
export interface TouchPoint {
  readonly x: number;
  readonly y: number;
}

export const MIN_ZOOM = 1;
export const MAX_ZOOM = 4;

/** A rectangle in pixels of the screen area. */
export interface ViewRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

export interface ImageViewConfig {
  /** How much of the image (px, on each axis) always stays inside the frame, so it can be grabbed again. */
  readonly keepVisiblePx: number;
}

export const DEFAULT_IMAGE_VIEW: ImageViewConfig = { keepVisiblePx: 80 };

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * O zoom e o deslocamento locais da imagem: só mudam como a imagem é mostrada, nada vai ao PC. `toImage` leva um ponto da
 * tela de volta ao ponto da imagem inteira, que é o que o toque manda.
 *
 * The origin is the top left corner of the image at rest (zoom 1, not moved). `frame` is the window it moves in, seen from
 * that corner: larger than the image when there is an empty part around it.
 */
export class ImageView {
  scale = MIN_ZOOM;
  panX = 0;
  panY = 0;
  /** Where the person left the image: a frame that shrinks holds it inside, and one that grows back gives the place back. */
  private wantedX = 0;
  private wantedY = 0;
  private frame: ViewRect;

  constructor(
    private width: number,
    private height: number,
    private readonly config: ImageViewConfig = DEFAULT_IMAGE_VIEW,
  ) {
    this.frame = { left: 0, top: 0, width, height };
  }

  /** O tamanho da imagem em repouso que o zoom e o deslocamento de agora supõem. */
  get size(): { readonly width: number; readonly height: number } {
    return { width: this.width, height: this.height };
  }

  /** The image is not where it rests: zoomed, moved or both. */
  get changed(): boolean {
    return this.scale !== MIN_ZOOM || this.panX !== 0 || this.panY !== 0;
  }

  /** Whether the image at rest and the frame still have these measures. */
  fits(width: number, height: number, frame: ViewRect): boolean {
    return (
      this.width === width &&
      this.height === height &&
      this.frame.left === frame.left &&
      this.frame.top === frame.top &&
      this.frame.width === frame.width &&
      this.frame.height === frame.height
    );
  }

  /**
   * A imagem ou o quadro mudou de tamanho: o deslocamento acompanha o tamanho da imagem e é limitado ao novo quadro. Devolve
   * se o deslocamento mudou (quem mostra a imagem tem de aplicar a transformação nova antes de mapear outro toque).
   */
  resize(
    width: number,
    height: number,
    frame: ViewRect = { left: 0, top: 0, width, height },
  ): boolean {
    const { panX, panY } = this;
    this.wantedX *= width / this.width;
    this.wantedY *= height / this.height;
    this.width = width;
    this.height = height;
    this.frame = frame;
    this.limit();
    return panX !== this.panX || panY !== this.panY;
  }

  reset(): void {
    this.scale = MIN_ZOOM;
    this.place(0, 0);
  }

  /**
   * `factor` multiplica o zoom em torno do centro ANTERIOR dos dedos (`center` menos `dx`/`dy`, o ponto que estava sob eles) e
   * `dx`/`dy` levam esse ponto junto com os dedos até `center`: o pedaço da imagem que estava entre os dedos continua entre eles.
   */
  pinch(factor: number, center: TouchPoint, dx: number, dy: number): void {
    if (!Number.isFinite(factor) || factor <= 0) return;
    const next = clamp(this.scale * factor, MIN_ZOOM, MAX_ZOOM);
    const ratio = next / this.scale;
    this.scale = next;
    this.place(
      center.x - (center.x - dx - this.panX) * ratio,
      center.y - (center.y - dy - this.panY) * ratio,
    );
  }

  /** Moves the image with the finger, at any zoom. */
  move(dx: number, dy: number): void {
    this.place(this.panX + dx, this.panY + dy);
  }

  toImage(point: TouchPoint): TouchPoint {
    return { x: (point.x - this.panX) / this.scale, y: (point.y - this.panY) / this.scale };
  }

  /** Whether the point is over the image, and not over the empty part of the frame. */
  contains(point: TouchPoint): boolean {
    const { x, y } = this.toImage(point);
    return x >= 0 && x <= this.width && y >= 0 && y <= this.height;
  }

  private place(x: number, y: number): void {
    this.wantedX = x;
    this.wantedY = y;
    this.limit();
    this.wantedX = this.panX;
    this.wantedY = this.panY;
  }

  /** The image goes anywhere in the frame, and past its edges as long as `keepVisiblePx` of it stays inside. */
  private limit(): void {
    const { left, top, width, height } = this.frame;
    this.panX = this.hold(this.wantedX, this.width * this.scale, left, width);
    this.panY = this.hold(this.wantedY, this.height * this.scale, top, height);
  }

  private hold(wanted: number, image: number, start: number, length: number): number {
    const keep = Math.min(this.config.keepVisiblePx, image, length);
    return clamp(wanted, start + keep - image, start + length - keep);
  }
}
