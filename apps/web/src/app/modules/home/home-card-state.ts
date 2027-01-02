import type { PcStatus } from '../../core/modules/pc-availability';
import type { HomeStatus } from '../../core/status/home-status.port';
import { devicesLabel } from './home-devices-label';

/** What the card says of its module now; `on` is also the dot of its icon in the bar. */
export interface HomeCardState {
  readonly label: string;
  readonly on: boolean;
}

const NONE = { online: 0, total: 0 };

/** The PC in use, when the app knows it now: `null` before the first answer and while the service does not answer. */
export function knownPc(status: HomeStatus, pc: PcStatus | null): PcStatus | null {
  return status.serviceDown || !status.pcs?.total ? null : pc;
}

/**
 * The state of a module, only when the app really knows it today: the TVs that answer and the PC in use, by its name.
 * Without an answer, or without devices, there is no state; "off" is said only when each device was told to be off
 * (`agent` is then `offline`) or when it is the PC in use, which the API tells by itself.
 */
export function cardStateOf(
  id: string,
  status: HomeStatus,
  pc: PcStatus | null = null,
): HomeCardState | null {
  if (id !== 'tv' && id !== 'pc') return null;
  const inUse = id === 'pc' ? knownPc(status, pc) : null;
  if (inUse?.name) {
    return {
      label: inUse.online
        ? $localize`:@@home.pc.state.on:Conectado a ${inUse.name}:name:`
        : $localize`:@@home.pc.state.off:Sem conexão com ${inUse.name}:name:`,
      on: inUse.online,
    };
  }
  const count = id === 'tv' ? status.tvs : status.pcs;
  if (!count || count.total === 0) return null;
  const on = count.online > 0;
  if (!on && status.agent !== 'offline') return null;
  const only = { pcs: NONE, tvs: NONE, [id === 'tv' ? 'tvs' : 'pcs']: count };
  return { label: devicesLabel({ ...status, ...only, agent: on ? 'online' : 'offline' }), on };
}
