import {
  type TriagedVideoInboxItem,
  type TriageDecision,
  type VideoClip,
  type VideoInboxItem,
  type VideoPlatform,
} from './video-inbox.model';
import { videoSourceKey } from './video-url-normalizer';

export interface TriageFilters {
  readonly decision: TriageDecision | 'active';
  readonly platform: VideoPlatform | 'all';
  readonly use: 'all' | 'video' | 'text';
  readonly search: string;
  readonly sort: 'date' | 'author' | 'duration';
}

export const DEFAULT_TRIAGE_FILTERS: TriageFilters = {
  decision: 'active',
  platform: 'all',
  use: 'all',
  search: '',
  sort: 'date',
};

export function filterInbox(
  items: readonly TriagedVideoInboxItem[],
  filters: TriageFilters,
  locale: string,
): TriagedVideoInboxItem[] {
  const search = filters.search.trim().toLocaleLowerCase(locale);
  return items
    .filter((item) => {
      const matchesDecision =
        filters.decision === 'active' ? item.triage !== 'trash' : item.triage === filters.decision;
      if (!matchesDecision) return false;
      if (filters.platform !== 'all' && item.platform !== filters.platform) return false;
      if (filters.use !== 'all' && !item.use[filters.use]) return false;
      return (
        !search ||
        [item.title, item.author, item.raw_text, item.source_key, item.canonical_url].some(
          (value) => value?.toLocaleLowerCase(locale).includes(search),
        )
      );
    })
    .sort((a, b) => {
      if (filters.sort === 'author') {
        const author = (a.author ?? '').localeCompare(b.author ?? '', locale, {
          sensitivity: 'base',
        });
        if (author) return author;
      }
      if (filters.sort === 'duration') {
        const duration = (a.duration_seconds ?? Infinity) - (b.duration_seconds ?? Infinity);
        if (duration) return duration;
      }
      return b.captured_at.localeCompare(a.captured_at);
    });
}

export function formatClips(clips: readonly VideoClip[]): string {
  return clips.map(({ start, end }) => `${start}-${end}`).join(', ');
}

export function parseClips(text: string): VideoClip[] | null {
  if (!text.trim()) return [];
  const clips: VideoClip[] = [];
  for (const range of text.split(',')) {
    const match = /^\s*(\d+(?:\.\d+)?(?:e[+-]?\d+)?)\s*-\s*(\d+(?:\.\d+)?(?:e[+-]?\d+)?)\s*$/.exec(
      range,
    );
    if (!match) return null;
    const [, from, to] = match;
    const start = Number(from);
    const end = Number(to);
    if (!Number.isFinite(start) || !Number.isFinite(end) || start >= end) return null;
    clips.push({ start, end });
  }
  return clips;
}

const DECISION_LABELS: Record<Exclude<TriageDecision, 'pending'>, string> = {
  transcribe: 'TRANSCREVER',
  keep: 'MANTER SEM TRANSCREVER',
  trash: 'LIXO',
};
const USE_LABELS = { video: 'USAR O VÍDEO', text: 'USAR O TEXTO' } as const;
const PENDING_LABEL = 'SEM DECISÃO';
const CLIPS_LABEL = 'TRECHOS';
const EMPTY_LIST = '-';
const CLIP_PRECISION = 10;

/** Identifier used in the copied text: the Instagram code, or the canonical URL for other links. */
export function triageRef(item: VideoInboxItem): string {
  const source = item.source_key ?? videoSourceKey(item.canonical_url);
  return source.replace(/^instagram:/, '');
}

/** Seconds as `m:ss.s`, the notation of the copied text. */
export function formatClipTime(seconds: number): string {
  const tenths = Math.round(seconds * CLIP_PRECISION);
  const minutes = Math.floor(tenths / (60 * CLIP_PRECISION));
  const rest = (tenths - minutes * 60 * CLIP_PRECISION) / CLIP_PRECISION;
  return `${minutes}:${rest.toFixed(1).padStart(4, '0')}`;
}

export function parseClipTime(text: string): number {
  const match = /^(\d+):(\d+(?:\.\d+)?)$/.exec(text.trim());
  return match ? Number(match[1]) * 60 + Number(match[2]) : NaN;
}

export function formatTriageText(items: readonly TriagedVideoInboxItem[]): string {
  const refs = (matches: (item: TriagedVideoInboxItem) => boolean) =>
    items.filter(matches).map(triageRef);
  const list = (values: readonly string[], separator = ', ') =>
    values.join(separator) || EMPTY_LIST;
  const pending = refs((item) => item.triage === 'pending');
  const decided = items.length - pending.length;
  const lines = [
    `Triagem dos vídeos: ${items.length} itens, ${decided} decididos, ${pending.length} sem decisão.`,
  ];
  for (const [decision, label] of Object.entries(DECISION_LABELS)) {
    const found = refs((item) => item.triage === decision);
    lines.push(`${label} (${found.length}): ${list(found)}`);
  }
  lines.push(`${PENDING_LABEL} (${pending.length}): ${list(pending)}`);
  for (const key of ['video', 'text'] as const) {
    const found = refs((item) => item.use[key]);
    lines.push(`${USE_LABELS[key]} (${found.length}): ${list(found)}`);
  }
  const clips = items
    .filter((item) => item.clips.length)
    .map(
      (item) =>
        `${triageRef(item)} ${item.clips
          .map(({ start, end }) => `${formatClipTime(start)}-${formatClipTime(end)}`)
          .join(', ')}`,
    );
  lines.push(`${CLIPS_LABEL} (${clips.length}): ${list(clips, '; ')}`);
  return lines.join('\n');
}

export interface TriageRestore {
  /** Items whose stored triage differs from the pasted one. */
  readonly changed: TriagedVideoInboxItem[];
  /** Distinct references found in the inbox. */
  readonly matched: number;
  /** Distinct references that match no item. */
  readonly unknown: number;
}

function splitRefs(text: string): string[] {
  return text === EMPTY_LIST ? [] : text.split(/[,\s]+/).filter(Boolean);
}

/**
 * Applies a text made by `formatTriageText`. Decisions replace the current ones; uses and clips
 * are replaced only when the text carries their lines, so older texts keep what is already set.
 * Returns null when no line is recognized.
 */
export function restoreTriageText(
  items: readonly TriagedVideoInboxItem[],
  text: string,
): TriageRestore | null {
  const decisions = new Map<string, TriageDecision>();
  const uses = { video: new Set<string>(), text: new Set<string>() };
  const clips = new Map<string, VideoClip[]>();
  const seen = new Set<string>();
  let hasDecisions = false;
  let hasUses = false;
  let hasClips = false;
  for (const line of text.split(/\r?\n/)) {
    const match = /^([^(:]+?)\s*\(\d+\):\s*(.*)$/.exec(line.trim());
    if (!match) continue;
    const [, label, body] = match;
    const decision = Object.entries(DECISION_LABELS).find(([, value]) => value === label)?.[0] as
      TriageDecision | undefined;
    const use = (['video', 'text'] as const).find((key) => USE_LABELS[key] === label);
    if (decision) {
      hasDecisions = true;
      for (const ref of splitRefs(body)) {
        decisions.set(ref, decision);
        seen.add(ref);
      }
    } else if (label === PENDING_LABEL) {
      hasDecisions = true;
    } else if (use) {
      hasUses = true;
      for (const ref of splitRefs(body)) {
        uses[use].add(ref);
        seen.add(ref);
      }
    } else if (label === CLIPS_LABEL) {
      hasClips = true;
      for (const part of body === EMPTY_LIST ? [] : body.split(';')) {
        const entry = /^\s*(\S+)\s+(.+)$/.exec(part);
        if (!entry) continue;
        const ranges = entry[2].split(',').map((range) => {
          const [start, end] = range.split('-').map(parseClipTime);
          return { start, end };
        });
        if (ranges.some(({ start, end }) => !(start < end))) continue;
        clips.set(entry[1], ranges);
        seen.add(entry[1]);
      }
    }
  }
  if (!hasDecisions && !hasUses && !hasClips) return null;
  const known = new Set(items.map(triageRef));
  const changed: TriagedVideoInboxItem[] = [];
  for (const item of items) {
    const ref = triageRef(item);
    const next: TriagedVideoInboxItem = {
      ...item,
      triage: hasDecisions ? (decisions.get(ref) ?? 'pending') : item.triage,
      use: hasUses ? { video: uses.video.has(ref), text: uses.text.has(ref) } : item.use,
      clips: hasClips ? (clips.get(ref) ?? []) : item.clips,
    };
    if (
      JSON.stringify([next.triage, next.use, next.clips]) !==
      JSON.stringify([item.triage, item.use, item.clips])
    ) {
      changed.push(next);
    }
  }
  const matched = [...seen].filter((ref) => known.has(ref)).length;
  return { changed, matched, unknown: seen.size - matched };
}
