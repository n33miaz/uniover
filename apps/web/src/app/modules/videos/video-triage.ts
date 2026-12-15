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

/** Largest clip bound (seconds) that survives the tenth-of-a-second notation of the copied text. */
const MAX_CLIP_SECONDS = 10_000_000;

export function isClipRange(start: number, end: number): boolean {
  return (
    Number.isFinite(start) &&
    Number.isFinite(end) &&
    start >= 0 &&
    end <= MAX_CLIP_SECONDS &&
    Math.round(start * CLIP_PRECISION) < Math.round(end * CLIP_PRECISION)
  );
}

export function parseClips(text: string): VideoClip[] | null {
  if (!text.trim()) return [];
  const clips: VideoClip[] = [];
  for (const range of text.split(',')) {
    // Exponents stay accepted: formatClips writes bounds below 1e-6 as `1e-7`, and the field must
    // read back what it shows. isClipRange still caps every bound at MAX_CLIP_SECONDS.
    const match = /^\s*(\d+(?:\.\d+)?(?:e[+-]?\d+)?)\s*-\s*(\d+(?:\.\d+)?(?:e[+-]?\d+)?)\s*$/.exec(
      range,
    );
    if (!match) return null;
    const start = Number(match[1]);
    const end = Number(match[2]);
    if (!isClipRange(start, end)) return null;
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
  // `%` is escaped too, so two distinct links never share a reference.
  return escapeRef(rawRef(item), /[%,;\s]/g);
}

function rawRef(item: VideoInboxItem): string {
  return (item.source_key ?? videoSourceKey(item.canonical_url)).replace(/^instagram:/, '');
}

function escapeRef(source: string, chars: RegExp): string {
  return source.replace(
    chars,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`,
  );
}

/** Maps every reference form a copied text may carry (current and older copies) to the current one. */
function refResolver(items: readonly VideoInboxItem[]): (ref: string) => string | undefined {
  const known = new Map<string, string | null>();
  const add = (form: string, ref: string) => {
    const owner = known.get(form);
    // A form shared by two items is ambiguous and is never resolved.
    if (owner === undefined) known.set(form, ref);
    else if (owner !== ref) known.set(form, null);
  };
  const current = new Set(items.map(triageRef));
  for (const ref of current) known.set(ref, ref);
  for (const item of items) {
    const ref = triageRef(item);
    // Older copies left `%` unescaped, and the oldest also left `;` unescaped.
    for (const form of [escapeRef(rawRef(item), /[,;\s]/g), rawRef(item)]) {
      if (!current.has(form)) add(form, ref);
    }
  }
  return (ref) => known.get(ref) ?? undefined;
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

/** A pasted clip that only differs from the stored one by the text's rounding keeps the stored value. */
function keepStoredClips(pasted: readonly VideoClip[], stored: readonly VideoClip[]): VideoClip[] {
  return pasted.map((clip, index) => {
    const old = stored[index];
    return old &&
      formatClipTime(old.start) === formatClipTime(clip.start) &&
      formatClipTime(old.end) === formatClipTime(clip.end)
      ? old
      : clip;
  });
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
 * Returns null when no reference matches an item, so unrelated or malformed text never wipes data.
 */
export function restoreTriageText(
  items: readonly TriagedVideoInboxItem[],
  text: string,
): TriageRestore | null {
  const decisions = new Map<string, TriageDecision>();
  const uses = { video: new Set<string>(), text: new Set<string>() };
  const hasUse = { video: false, text: false };
  const clips = new Map<string, VideoClip[]>();
  // Items whose clip entry is present but unreadable keep their stored clips.
  const unreadable = new Set<string>();
  const seen = new Set<string>();
  const resolve = refResolver(items);
  let hasDecisions = false;
  let hasClips = false;
  // A section replaces stored data only when it is empty on purpose (`-`) or names a known item,
  // so a reference matched in one section never authorizes changes from unrelated ones.
  const refsOf = (body: string) => splitRefs(body).map((ref) => resolve(ref) ?? ref);
  const known = (ref: string) => resolve(ref) !== undefined;
  for (const line of text.split(/\r?\n/)) {
    const match = /^([^(:]+?)\s*\(\d+\):\s*(.*)$/.exec(line.trim());
    if (!match) continue;
    const [, label, body] = match;
    const decision = Object.entries(DECISION_LABELS).find(([, value]) => value === label)?.[0] as
      TriageDecision | undefined;
    const use = (['video', 'text'] as const).find((key) => USE_LABELS[key] === label);
    if (decision || label === PENDING_LABEL) {
      const refs = refsOf(body);
      if (refs.some(known)) hasDecisions = true;
      for (const ref of refs) {
        decisions.set(ref, decision ?? 'pending');
        seen.add(ref);
      }
    } else if (use) {
      const refs = refsOf(body);
      if (body === EMPTY_LIST || refs.some(known)) hasUse[use] = true;
      for (const ref of refs) {
        uses[use].add(ref);
        seen.add(ref);
      }
    } else if (label === CLIPS_LABEL) {
      for (const part of body === EMPTY_LIST ? [] : body.split(/;\s+/)) {
        const entry = /^\s*(\S+)\s+(.+)$/.exec(part);
        if (!entry) continue;
        const ref = resolve(entry[1]) ?? entry[1];
        const ranges = entry[2].split(',').flatMap((range) => {
          const bounds = range.split('-').map(parseClipTime);
          return bounds.length === 2 && isClipRange(bounds[0], bounds[1])
            ? [{ start: bounds[0], end: bounds[1] }]
            : [];
        });
        if (!ranges.length) {
          if (known(ref)) unreadable.add(ref);
          continue;
        }
        seen.add(ref);
        if (!known(ref)) continue;
        clips.set(ref, ranges);
        hasClips = true;
      }
      if (body === EMPTY_LIST) hasClips = true;
    }
  }
  const matched = [...seen].filter(known).length;
  if (!matched) return null;
  const changed: TriagedVideoInboxItem[] = [];
  for (const item of items) {
    const ref = triageRef(item);
    const next: TriagedVideoInboxItem = {
      ...item,
      triage: hasDecisions ? (decisions.get(ref) ?? item.triage) : item.triage,
      use: {
        video: hasUse.video ? uses.video.has(ref) : item.use.video,
        text: hasUse.text ? uses.text.has(ref) : item.use.text,
      },
      clips: hasClips
        ? keepStoredClips(clips.get(ref) ?? (unreadable.has(ref) ? item.clips : []), item.clips)
        : item.clips,
    };
    if (
      JSON.stringify([next.triage, next.use, next.clips]) !==
      JSON.stringify([item.triage, item.use, item.clips])
    ) {
      changed.push(next);
    }
  }
  return { changed, matched, unknown: seen.size - matched };
}
