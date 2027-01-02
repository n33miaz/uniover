import { type AddFoundTv, type AddPc, PHONE_PC, type TvAddApi } from './tv-add-api';
import type { AddFailure } from './tv-add-failure';
import { ADD_KIND_ACCEPT } from './tv-add-steps';

/** The failures of a PC that did not reach the TV, or that nobody reached: this phone may still reach it. */
const NOT_REACHED: ReadonlySet<AddFailure> = new Set([
  'unreachable',
  'timeout',
  'offline',
  'gone',
  'switch',
]);

/** This phone and the TV as its own search found it. */
export interface PhoneWay {
  readonly pc: AddPc;
  readonly tv: AddFoundTv;
}

/**
 * The same TV, seen by this phone, when the PC did not reach it. Each side has its own ids, so only one TV of the same kind
 * with the same name will do: in doubt none is asked, or the question could show on another TV.
 */
export async function wayByPhone(
  api: Pick<TvAddApi, 'scan'>,
  pcs: readonly AddPc[],
  wanted: AddFoundTv,
  why: AddFailure,
): Promise<PhoneWay | null> {
  const pc = pcs.find((item) => item.slug === PHONE_PC);
  if (!pc || !wanted.name || !NOT_REACHED.has(why) || ADD_KIND_ACCEPT[wanted.kind] === 'none') {
    return null;
  }
  const { items } = await api.scan(PHONE_PC);
  const same = items.filter((tv) => tv.kind === wanted.kind && tv.name === wanted.name);
  return same.length === 1 ? { pc, tv: same[0] } : null;
}
