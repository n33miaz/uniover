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
 * O computador que acabou de se ligar à conta: online, não revogado e que não estava na primeira resposta ou foi criado
 * depois que a página abriu (a pessoa pode ter entrado na conta com a instalação já em curso).
 */
export function justConnected(
  agents: readonly DeviceAgent[],
  known: ReadonlySet<string>,
  openedAt: number,
): DeviceAgent | null {
  return (
    agents.find(
      (a) => a.connected && !a.revoked && (!known.has(a.id) || Date.parse(a.createdAt) >= openedAt),
    ) ?? null
  );
}

export interface PcWatch extends PcWatchConfig {
  readonly list: () => Promise<readonly DeviceAgent[]>;
  readonly doc: EventTarget & { readonly visibilityState: DocumentVisibilityState };
  readonly openedAt: number;
  readonly found: (agent: DeviceAgent) => void;
}

/**
 * Pergunta pelos computadores da conta até o novo aparecer. A volta da aba ao primeiro plano consulta na hora, porque o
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
      const agent = stopped ? null : justConnected(agents, known, watch.openedAt);
      if (agent) {
        stop();
        watch.found(agent);
      }
    } catch (error) {
      if (error instanceof HttpErrorResponse && (error.status === 401 || error.status === 403))
        stop();
    } finally {
      busy = false;
    }
  };
  const onVisible = () => {
    if (watch.doc.visibilityState === 'visible') void check();
  };
  const timer = setInterval(() => void check(), watch.intervalMs);
  const limit = setTimeout(() => stop(), watch.maxMs);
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
