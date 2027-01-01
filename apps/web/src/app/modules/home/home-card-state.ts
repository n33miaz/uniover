import type { HomeStatus } from '../../core/status/home-status.port';
import { devicesLabel } from './home-devices-label';

/** What the card says of its module now; `on` is also the dot of its icon in the bar. */
export interface HomeCardState {
  readonly label: string;
  readonly on: boolean;
}

/** The modules whose state the home reads: their cards keep the room of it from the first drawing. */
export const hasCardState = (id: string): boolean => id === 'tv' || id === 'pc';

const NONE = { online: 0, total: 0 };

/**
 * The state of a module, only when the app really knows it today: the TVs and the PCs that answer. Without an answer, or
 * without devices, there is no state; "off" is said only when each device was told to be off (`agent` is then `offline`).
 */
export function cardStateOf(id: string, status: HomeStatus): HomeCardState | null {
  if (!hasCardState(id)) return null;
  const count = id === 'tv' ? status.tvs : status.pcs;
  if (!count || count.total === 0) return null;
  const on = count.online > 0;
  if (!on && status.agent !== 'offline') return null;
  const only = { pcs: NONE, tvs: NONE, [id === 'tv' ? 'tvs' : 'pcs']: count };
  return { label: devicesLabel({ ...status, ...only, agent: on ? 'online' : 'offline' }), on };
}
