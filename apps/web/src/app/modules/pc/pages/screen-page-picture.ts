import { computed, signal } from '@angular/core';
import type {
  ScreenConnectionState,
  ScreenFrameView,
  ScreenLink,
} from '../data/screen-connection-state';
import type { ScreenViewerFrame } from '../data/screen-viewer';

/** What the picture reads from the page and what it hands back. */
export interface ScreenPictureSources {
  readonly state: ScreenConnectionState;
  /** The canvas on the page; `undefined` while the template has none. */
  readonly canvas: () => HTMLCanvasElement | undefined;
  /** A frame of the session in use was drawn: the page ends what waited for it and asks for the next one. */
  readonly shown: (link: ScreenLink) => void;
}

/** Where `position` falls along one monitor axis, in percent; `null` outside of it. */
function axisPercent(position: number, origin: number, extent: number): number | null {
  const offset = position - origin;
  if (offset < 0 || offset >= extent) return null;
  return Math.min(100, Math.max(0, (offset / extent) * 100));
}

/** The picture of the PC on show: draws each frame, and tells which monitor it is, where the cursor is and if a touch is safe. */
export class ScreenPagePicture {
  constructor(private readonly sources: ScreenPictureSources) {}

  /** The proportion of the painted frame: in full screen the stage follows it, so the image is not distorted. */
  readonly ratio = signal(16 / 9);

  /** The selected monitor, from the last list the PC sent. */
  readonly current = computed(() => {
    const { monitors, monitorId } = this.sources.state;
    return monitors().find((item) => item.id === monitorId()) ?? null;
  });

  /**
   * A direct touch only counts when the frame on show is the one of the selected monitor, in the arrangement of the last
   * `s.mon`: right after changing the monitor (or when the arrangement changes) the image is still the previous one, and a
   * touch on it would land in the wrong place. An old frame that arrives after the change belongs to the old request and
   * does not enable it again.
   */
  readonly touchReady = computed(() => {
    const { state } = this.sources;
    const painted = state.painted();
    const monitor = this.current();
    const layout = state.layout();
    return (
      !state.reconnecting() &&
      painted !== null &&
      monitor !== null &&
      layout !== null &&
      painted.layout === layout &&
      painted.monitor.id === monitor.id &&
      painted.monitor.width === monitor.width &&
      painted.monitor.height === monitor.height
    );
  });

  /** The cursor position, in percent of the image; `null` when it is not over this monitor. */
  readonly pointer = computed(() => {
    const monitor = this.current();
    const cursor = this.sources.state.cursor();
    if (!monitor || !cursor) return null;
    const left = axisPercent(cursor.x, monitor.x ?? 0, monitor.width);
    const top = axisPercent(cursor.y, monitor.y ?? 0, monitor.height);
    return left === null || top === null ? null : { left, top };
  });

  /**
   * Draws `frame`, unless its session was replaced while the image was decoded. Rejects when the image is not usable.
   * The blocks that changed are drawn together or not at all: when one is not usable, a whole image is asked instead.
   */
  async paint(link: ScreenLink, frame: ScreenViewerFrame, view: ScreenFrameView): Promise<void> {
    const { state } = this.sources;
    const { width, height } = frame;
    const parts = frame.parts ?? [{ x: 0, y: 0, width, height, chunks: frame.chunks }];
    const decoded = await Promise.allSettled(
      parts.map(({ chunks }) => createImageBitmap(new Blob(chunks, { type: 'image/jpeg' }))),
    );
    const bitmaps = decoded.map((image) => (image.status === 'fulfilled' ? image.value : null));
    try {
      const canvas = this.sources.canvas();
      if (state.link !== link || !canvas) return;
      // The size the decoder gave back is checked too.
      const usable = parts.every((part, index) => {
        const image = bitmaps[index];
        return image?.width === part.width && image.height === part.height;
      });
      if (frame.parts && (!usable || canvas.width !== width || canvas.height !== height)) {
        link.painting = false;
        link.loop.restart();
        link.loop.answered();
        return;
      }
      if (!usable) throw new Error('imagem diverge do cabeçalho');
      if (canvas.width !== width) canvas.width = width;
      if (canvas.height !== height) canvas.height = height;
      const context = canvas.getContext('2d');
      if (!context) throw new Error('canvas indisponível');
      parts.forEach(({ x, y }, index) => context.drawImage(bitmaps[index]!, x, y));
      link.shown = frame.sequence;
      this.ratio.set(width / height);
      state.painted.set(view);
      state.hasFrame.set(true);
    } finally {
      for (const bitmap of bitmaps) bitmap?.close();
    }
    if (state.link !== link) return;
    link.painting = false;
    this.sources.shown(link);
  }

  /**
   * The canvas lost its content, or came back empty, with the same size: no image is on show, and a whole one is asked.
   * Both moments count, because what is drawn between them is lost too.
   */
  contentLost(): void {
    const { link } = this.sources.state;
    if (!link) return;
    link.shown = undefined;
    link.loop.restart();
  }

  /** Takes the last frame, its cursor and the monitor list off the screen. */
  clear(): void {
    const { state } = this.sources;
    const canvas = this.sources.canvas();
    if (canvas && state.hasFrame()) {
      canvas.width = 1;
      canvas.height = 1;
    }
    state.hasFrame.set(false);
    state.cursor.set(null);
    state.monitors.set([]);
    state.monitorId.set(null);
    state.layout.set(null);
    state.painted.set(null);
  }
}
