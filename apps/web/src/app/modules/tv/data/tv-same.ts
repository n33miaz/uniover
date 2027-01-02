import type { TvSummary } from './tv-types';

/** The TV of a PC that was proven to be `tv`, a record of the phone; nothing when the list does not have it. */
export function pcRecord(tv: TvSummary, list: readonly TvSummary[]): TvSummary | undefined {
  return tv.sameAs === undefined ? undefined : list.find((other) => other.id === tv.sameAs);
}

/** The record of the phone that was proven to be `tv`, which a PC has. */
export function phoneRecord(tv: TvSummary, list: readonly TvSummary[]): TvSummary | undefined {
  return list.find((other) => other.sameAs === tv.id);
}

/** One entry for each TV. `byPhone` says which of two records of the same one is used: the one of the phone or of the PC. */
export function oneOfEach(
  list: readonly TvSummary[],
  byPhone: (phone: TvSummary, pc: TvSummary) => boolean,
): readonly TvSummary[] {
  return list.filter((tv) => {
    const pc = pcRecord(tv, list);
    if (pc) return byPhone(tv, pc);
    const phone = phoneRecord(tv, list);
    return !phone || !byPhone(phone, tv);
  });
}
