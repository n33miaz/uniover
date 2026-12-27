import type { VideoInboxItem } from './video-inbox.model';
import { videoSourceKey } from './video-url-normalizer';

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
export function refResolver(items: readonly VideoInboxItem[]): (ref: string) => string | undefined {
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
