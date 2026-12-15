import { HttpErrorResponse } from '@angular/common/http';
import { InjectionToken } from '@angular/core';
import type { DeviceAgent } from './devices-api';

export interface PcWatchConfig {
  /** Intervalo entre as consultas com a página aberta (em segundo plano o navegador espaça mais). */
  readonly intervalMs: number;
  /** Depois disso a página para de perguntar: a instalação já terminou ou foi deixada para depois. */
  readonly maxMs: number;
}

export const PC_WATCH_CONFIG = new InjectionToken<PcWatchConfig>('PC_WATCH_CONFIG', {
  providedIn: 'root',
  factory: () => ({ intervalMs: 4_000, maxMs: 45 * 60_000 }),
});

/**
 * Os computadores que apareceram depois que a página abriu: não revogados e fora da primeira resposta, ou criados depois
 * da abertura (a pessoa pode ter entrado na conta com a instalação já em curso). Ligados ou ainda não.
 */
export function newPcs(
  agents: readonly DeviceAgent[],
  known: ReadonlySet<string>,
  openedAt: number,
): readonly DeviceAgent[] {
  return agents.filter(
    (a) => !a.revoked && (!known.has(a.id) || Date.parse(a.createdAt) >= openedAt),
  );
}

export interface PcWatch extends PcWatchConfig {
  readonly list: () => Promise<readonly DeviceAgent[]>;
  readonly doc: EventTarget & { readonly visibilityState: DocumentVisibilityState };
  readonly openedAt: number;
  /** O computador que a pessoa aprovou ou confirmou: só ele termina a espera. */
  readonly expected?: () => string | null;
  /** O computador esperado se conectou; a vigia já parou. */
  readonly found?: (agent: DeviceAgent) => void;
  /**
   * Os outros computadores novos, a cada consulta. A API não diz de quem é cada um: pode ser o de outra pessoa, então quem
   * recebe pergunta antes de usar.
   */
  readonly others: (agents: readonly DeviceAgent[]) => void;
  /** A conta não lista computadores: daqui não sai mais resposta. */
  readonly refused?: () => void;
  /** O limite de tempo passou sem o computador esperado. */
  readonly expired?: () => void;
}

/**
 * Pergunta pelos computadores da conta até o esperado se conectar. A volta da aba ao primeiro plano consulta na hora, porque o
 * navegador espaça os temporizadores de uma aba oculta. Para sozinho no achado, no limite de tempo e numa recusa da API
 * (401/403: a conta não lista computadores). Devolve a função que para.
 */
export function watchNewPc(watch: PcWatch): () => void {
  let known: ReadonlySet<string> | null = null;
  let busy = false;
  let stopped = false;
  const check = async () => {
    if (busy || stopped) return;
    busy = true;
    try {
      const agents = await watch.list();
      known ??= new Set(agents.map((a) => a.id));
      if (stopped) return;
      const expected = watch.expected?.() ?? null;
      const agent = agents.find((a) => a.id === expected && a.connected && !a.revoked);
      if (agent) {
        stop();
        watch.found?.(agent);
        return;
      }
      watch.others(newPcs(agents, known, watch.openedAt).filter((a) => a.id !== expected));
    } catch (error) {
      if (error instanceof HttpErrorResponse && (error.status === 401 || error.status === 403)) {
        const running = !stopped;
        stop();
        if (running) watch.refused?.();
      }
    } finally {
      busy = false;
    }
  };
  const onVisible = () => {
    if (watch.doc.visibilityState === 'visible') void check();
  };
  const timer = setInterval(() => void check(), watch.intervalMs);
  const limit = setTimeout(() => {
    stop();
    watch.expired?.();
  }, watch.maxMs);
  watch.doc.addEventListener('visibilitychange', onVisible);
  function stop() {
    stopped = true;
    clearInterval(timer);
    clearTimeout(limit);
    watch.doc.removeEventListener('visibilitychange', onVisible);
  }
  void check();
  return stop;
}
