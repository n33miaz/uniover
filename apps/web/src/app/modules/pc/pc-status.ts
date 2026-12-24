import type { TvPhase } from '../../shared/ui/status-phase';
import type { PcPhase } from './data/pc-store';

/** The path the commands take now: straight to the PC or through the cloud. */
type PcPath = 'direct' | 'cloud';

/** The PC state drawn with the TV's dot: connected, connecting, PC off, or no PC set up. */
export function pcDotPhase(phase: PcPhase): TvPhase {
  switch (phase) {
    case 'ready':
      return 'connected';
    case 'loading':
      return 'connecting';
    case 'offline':
      return 'pc-off';
    default:
      return 'agent-off';
  }
}

export function pcStatusLabel(phase: PcPhase, path: PcPath): string {
  switch (phase) {
    case 'ready':
      return path === 'direct'
        ? $localize`:@@pc.status.direct:Conectado, direto`
        : $localize`:@@pc.status.ready:Conectado`;
    case 'offline':
      return $localize`:@@pc.status.offline:Sem Conexão`;
    case 'unavailable':
      return $localize`:@@pc.status.unavailable:Sem PC`;
    default:
      return $localize`:@@pc.status.loading:Conectando`;
  }
}

/** Pela dica do ponto: o caminho que os comandos fazem agora (o leitor de tela já lê a palavra do estado). */
export function pcStatusHint(phase: PcPhase, path: PcPath): string | null {
  if (phase !== 'ready') return null;
  return path === 'direct'
    ? $localize`:@@pc.status.direct-hint:Conexão direta com o PC`
    : $localize`:@@pc.status.cloud-hint:Pela nuvem`;
}
