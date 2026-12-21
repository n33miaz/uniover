export interface TranscriptCue {
  readonly start: number;
  readonly text: string;
}

export interface ClipMarks {
  readonly start: number | null;
  readonly end: number | null;
}

export const MIN_RATE = 0.5;
export const MAX_RATE = 2;
export const RATE_STEP = 0.25;
export const DEFAULT_FPS = 30;
export const SEEK_STEP_SECONDS = 5;

export function clampTime(time: number, duration: number): number {
  if (!Number.isFinite(time)) return 0;
  const max = Number.isFinite(duration) && duration > 0 ? duration : Number.POSITIVE_INFINITY;
  return Math.min(Math.max(time, 0), max);
}

export function clampRate(rate: number): number {
  if (!Number.isFinite(rate)) return 1;
  return Math.min(Math.max(rate, MIN_RATE), MAX_RATE);
}

/** Duration of one frame; falls back to the default fps for invalid values. */
export function frameDuration(fps: number): number {
  return 1 / (Number.isFinite(fps) && fps > 0 ? fps : DEFAULT_FPS);
}

/** Sets the start or end mark, keeping start <= end (the other mark is dropped on conflict). */
export function markClip(marks: ClipMarks, kind: 'start' | 'end', time: number): ClipMarks {
  if (kind === 'start') {
    return { start: time, end: marks.end !== null && marks.end < time ? null : marks.end };
  }
  return { start: marks.start !== null && marks.start > time ? null : marks.start, end: time };
}

/** Index of the last cue starting at or before `time`, or -1 before the first one. */
export function activeCueIndex(cues: readonly TranscriptCue[], time: number): number {
  let index = -1;
  for (let i = 0; i < cues.length; i++) {
    if (cues[i].start <= time) index = i;
    else break;
  }
  return index;
}

export function formatPlayerTime(seconds: number): string {
  const safe = Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
  const minutes = Math.floor(safe / 60);
  const rest = (safe - minutes * 60).toFixed(2).padStart(5, '0');
  return `${minutes}:${rest}`;
}

const INSTAGRAM_PATH = /^\/(?:[\w.]+\/)?(reel|reels|p|tv)\/([\w-]+)\/?$/;

/**
 * Canonical https permalink for an Instagram reel or post, without query or
 * tracking parameters; null for anything else.
 */
export function instagramPermalink(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  const host = parsed.hostname.replace(/^www\./, '');
  if (parsed.protocol !== 'https:' || host !== 'instagram.com') return null;
  const match = INSTAGRAM_PATH.exec(parsed.pathname);
  if (!match) return null;
  const kind = match[1] === 'reels' ? 'reel' : match[1];
  return `https://www.instagram.com/${kind}/${match[2]}/`;
}

/** Official Instagram embed URL for a reel or post link; null for anything else. */
export function instagramEmbedUrl(url: string): string | null {
  const permalink = instagramPermalink(url);
  return permalink ? `${permalink}embed` : null;
}
