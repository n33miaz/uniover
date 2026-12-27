import { AgentState } from './home-status.port';

/**
 * O último estado do agente é lembrado por conta: o estado é o do agente DA TV daquela conta, então uma conta nunca pode
 * pintar a Início da outra no mesmo navegador. "none" lembra que a conta não tem agente (a Início já abre sem ponto).
 * A chave antiga (uma só para todos) é apagada na partida.
 */
const AGENT_CACHE_PREFIX = 'uniover.home.agent.v2.';
const LEGACY_AGENT_CACHE_KEY = 'uniover.home.agent.v1';

export type CachedAgent = Exclude<AgentState, 'unknown'> | 'none';

/** Per account memory of the agent state in `localStorage`; a blocked storage is silently ignored. */
export class HomeAgentCache {
  private readonly storage: Storage | null;

  constructor(doc: Document) {
    this.storage = openStorage(doc);
  }

  /** Só estados afirmativos entram no cache (ou "none"); valor inválido não pode pintar uma casa que não conhecemos. */
  read(account: string | null): CachedAgent | null {
    if (account === null) return null;
    try {
      const value = this.storage?.getItem(AGENT_CACHE_PREFIX + account);
      return value === 'online' || value === 'offline' || value === 'none' ? value : null;
    } catch {
      return null;
    }
  }

  write(account: string | null | undefined, agent: AgentState | 'none'): void {
    if (agent === 'unknown') return;
    try {
      if (account) this.storage?.setItem(AGENT_CACHE_PREFIX + account, agent);
    } catch {
      // Armazenamento pode estar bloqueado: o estado atual ainda continua útil nesta visita.
    }
  }

  forget(account: string | null | undefined): void {
    try {
      if (account) this.storage?.removeItem(AGENT_CACHE_PREFIX + account);
    } catch {
      // Armazenamento bloqueado: nada a apagar.
    }
  }

  dropLegacy(): void {
    try {
      this.storage?.removeItem(LEGACY_AGENT_CACHE_KEY);
    } catch {
      // Armazenamento bloqueado: a chave antiga só deixa de ser lida, nada mais depende dela.
    }
  }
}

function openStorage(doc: Document): Storage | null {
  try {
    return doc.defaultView?.localStorage ?? null;
  } catch {
    return null;
  }
}
