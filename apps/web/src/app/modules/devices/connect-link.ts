import { DOCUMENT } from '@angular/common';
import { Injectable, InjectionToken, inject } from '@angular/core';
import { problemOf } from '../../core/auth/api-problem';
import { SessionState } from '../../core/session/session-state';
import { type ApprovedPc, DevicesApi } from './devices-api';

export interface ConnectLinkConfig {
  /** Quanto a API pode segurar cada consulta; a resposta sai na hora em que o computador entra. */
  readonly waitSeconds: number;
  /** Espera depois de uma falha (rede fora, servidor trocando). */
  readonly retryMs: number;
}

export const CONNECT_LINK_CONFIG = new InjectionToken<ConnectLinkConfig>('CONNECT_LINK_CONFIG', {
  providedIn: 'root',
  factory: () => ({ waitSeconds: 20, retryMs: 2_000 }),
});

/** Leva esta aba a outro endereço; os testes trocam por um registro. */
export const LEAVE_TO = new InjectionToken<(url: string) => void>('LEAVE_TO', {
  providedIn: 'root',
  factory: () => {
    const { location } = inject(DOCUMENT);
    return (url) => location.replace(url);
  },
});

/** O programa deste computador, à espera em `127.0.0.1` com a senha que só ele conhece. */
export interface LocalProgram {
  readonly port: number;
  readonly state: string;
}

export const SESSION_KEY = 'uniover.connect-session';
const LOCAL = /^pc=(4783[1-8])\.([\w-]{20,64})$/;

interface StoredSession {
  readonly id: string;
  readonly userId: string;
  readonly expiresAt: string;
  readonly done?: boolean;
}

/** O que o instalador pôs no endereço ao abrir a página; qualquer outra forma (ou porta) é ignorada. */
export function readLocalProgram(fragment: string | null): LocalProgram | null {
  const match = LOCAL.exec(fragment ?? '');
  return match ? { port: Number(match[1]), state: match[2] } : null;
}

export interface LinkWatch {
  readonly connected: (pc: ApprovedPc) => void;
  /** A instalação venceu ou não é desta conta. */
  readonly ended: () => void;
}

/**
 * O elo entre a página com a conta aberta e o computador que sai dela. A instalação fica guardada no navegador, para a aba
 * que baixou o programa e a que ele abre serem a mesma; a API diz qual computador veio dela, e só esse muda a página.
 */
@Injectable({ providedIn: 'root' })
export class ConnectLink {
  private readonly api = inject(DevicesApi);
  private readonly config = inject(CONNECT_LINK_CONFIG);
  private readonly leaveTo = inject(LEAVE_TO);
  private readonly session = inject(SessionState);
  private memory: StoredSession | null = null;
  private readonly opening = new Map<string, Promise<StoredSession>>();

  /** A instalação em curso desta conta, ou uma nova. */
  async begin(userId: string): Promise<string> {
    const saved = this.read(userId);
    if (saved && !saved.done) return saved.id;
    let opening = this.opening.get(userId);
    if (!opening) {
      opening = this.open(userId).finally(() => this.opening.delete(userId));
      this.opening.set(userId, opening);
    }
    return (await opening).id;
  }

  /** A instalação que esta conta já tem neste navegador, mesmo a que já terminou. */
  current(userId: string): string | null {
    return this.read(userId)?.id ?? null;
  }

  /**
   * A pessoa pediu uma instalação nova: a guardada sai, mesmo sem constar como terminada (aprovada à mão ou com a aba
   * fechada, ela já pode ter um computador). Retomar (recarga, programa que abre a página) não passa por aqui.
   */
  startOver(): void {
    this.memory = null;
    try {
      localStorage.removeItem(SESSION_KEY);
    } catch {
      // Sem armazenamento não havia o que tirar.
    }
  }

  /**
   * Entrega ao programa deste computador um bilhete curto da conta. O destino é sempre o próprio computador: quem mandar este
   * endereço a outra pessoa não recebe nada.
   */
  async handOver(userId: string, program: LocalProgram, leaving: () => void): Promise<void> {
    const ticket = await this.ticket(userId);
    // Com outra conta aberta (ou nenhuma), o bilhete ligaria o computador à conta errada.
    if (!this.isOpen(userId)) return;
    leaving();
    const query = new URLSearchParams({ state: program.state, ticket });
    this.leaveTo(`http://127.0.0.1:${program.port}/link?${query}`);
  }

  /** Espera o computador desta instalação, sem perguntar de tempos em tempos: a API responde quando ele entra. */
  watch(id: string, watch: LinkWatch): () => void {
    let stopped = false;
    const cancel = new AbortController();
    const follow = async () => {
      while (!stopped) {
        const askedAt = Date.now();
        try {
          const { status, computer } = await this.api.connectStatus(
            id,
            this.config.waitSeconds,
            cancel.signal,
          );
          if (stopped) return;
          if (status === 'connected' && computer) {
            this.finish(id);
            watch.connected(computer);
            return;
          }
          if (status === 'expired') return this.end(id, watch);
        } catch (error) {
          if (stopped) return;
          const status = problemOf(error)?.status ?? 0;
          if (status === 401 || status === 403 || status === 404) return this.end(id, watch);
        }
        // A resposta veio antes da espera combinada: falha, ou um intermediário que não segura a consulta.
        if (Date.now() - askedAt < this.config.retryMs)
          await new Promise((done) => setTimeout(done, this.config.retryMs));
      }
    };
    void follow();
    return () => {
      stopped = true;
      cancel.abort();
    };
  }

  private async ticket(userId: string): Promise<string> {
    const id = await this.begin(userId);
    try {
      return (await this.api.connectTicket(id)).ticket;
    } catch (error) {
      // A instalação guardada já tem computador ou venceu: esta é outra.
      if (problemOf(error)?.status !== 404 || !this.isOpen(userId)) throw error;
      this.finish(id);
      return (await this.api.connectTicket(await this.begin(userId))).ticket;
    }
  }

  private async open(userId: string): Promise<StoredSession> {
    const { id, expiresAt } = await this.api.openConnectSession();
    const session = { id, userId, expiresAt };
    // O lugar guardado é um só: a resposta atrasada de outra conta não toma o de quem está aqui.
    return this.isOpen(userId) ? this.write(session) : session;
  }

  private isOpen(userId: string): boolean {
    return this.session.user()?.id === userId;
  }

  private end(id: string, watch: LinkWatch): void {
    this.finish(id);
    watch.ended();
  }

  private finish(id: string): void {
    const saved = this.load();
    if (saved?.id === id) this.write({ ...saved, done: true });
  }

  private read(userId: string): StoredSession | null {
    const saved = this.load();
    return saved?.userId === userId && Date.parse(saved.expiresAt) > Date.now() ? saved : null;
  }

  private load(): StoredSession | null {
    try {
      const saved = JSON.parse(localStorage.getItem(SESSION_KEY) ?? 'null') as StoredSession | null;
      if (typeof saved?.id === 'string' && typeof saved.userId === 'string') return saved;
    } catch {
      // Sem armazenamento vale o que esta aba lembra.
    }
    return this.memory;
  }

  private write(session: StoredSession): StoredSession {
    this.memory = session;
    try {
      localStorage.setItem(SESSION_KEY, JSON.stringify(session));
    } catch {
      // Navegação restrita: a outra aba começa a própria instalação.
    }
    return session;
  }
}
