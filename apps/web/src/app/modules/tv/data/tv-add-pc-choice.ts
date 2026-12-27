import type { AddPc } from './tv-add-api';

export type PcState = 'ready' | 'off' | 'taken' | 'no-tv';

/** What the add flow knows about the PCs beyond the list itself. */
export interface PcClaims {
  /** PCs that already have a TV in the list of this device. */
  taken: ReadonlySet<string | null>;
  /** PCs the API refused for having a TV already (409). */
  refused: ReadonlySet<string>;
  /** The PC this flow created a TV for. */
  created: string | undefined;
}

export function pcState(pc: AddPc, claims: PcClaims): PcState {
  const refused = claims.refused.has(pc.slug);
  if (pc.shared) return pc.inUse || refused ? 'taken' : pc.online ? 'ready' : 'off';
  if (pc.tvId === null) return 'no-tv';
  const taken = claims.taken.has(pc.slug) || refused;
  if (taken && claims.created !== pc.slug) return 'taken';
  return pc.online ? 'ready' : 'off';
}

/**
 * Any PC of the account that is on can be chosen: one that has a TV reconnects it, with no new TV and no accept. Left
 * out is only what the API refused with a TV this list does not show (choosing it again would fail the same way). A
 * shared PC serves only while it controls no TV.
 */
export function pcChoosable(pc: AddPc, refused: ReadonlySet<string>): boolean {
  if (!pc.online || refused.has(pc.slug)) return false;
  return pc.shared ? !pc.inUse : pc.tvId !== null;
}

/**
 * This phone, when the app can do it; then an own PC that is on, first one without a TV (it leaves none behind); a PC
 * shared with the account comes last. The order within each group is the order of the list.
 */
export function bestPc(
  list: readonly AddPc[],
  claims: PcClaims,
  except: AddPc | null = null,
): AddPc | null {
  const usable = list.filter((pc) => pc.slug !== except?.slug && pcChoosable(pc, claims.refused));
  const own = usable.filter((pc) => !pc.shared);
  return own.find((pc) => pcState(pc, claims) === 'ready') ?? own[0] ?? usable[0] ?? null;
}
