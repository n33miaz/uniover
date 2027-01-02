import { Injectable, InjectionToken, computed, inject, signal } from '@angular/core';
import type { ApprovedPc } from './devices-api';

/**
 * Onde a pessoa está na instalação. `approved` é o intervalo entre a aprovação e a conexão do computador: ainda é o
 * passo de aprovar.
 */
export type ConnectPhase =
  'start' | 'download' | 'open' | 'install' | 'approve' | 'approved' | 'connected';

export const PHASE_STEP: Readonly<Record<ConnectPhase, number>> = {
  start: 1,
  download: 2,
  open: 3,
  install: 4,
  approve: 5,
  approved: 5,
  connected: 6,
};
export const STEP_COUNT = 6;

/** A fase que vem depois, para o botão de seguir e para a volta à página. */
const NEXT: Partial<Record<ConnectPhase, ConnectPhase>> = {
  download: 'open',
  open: 'install',
  install: 'approve',
  approve: 'approved',
};
const BACK: Partial<Record<ConnectPhase, ConnectPhase>> = {
  download: 'start',
  open: 'download',
  install: 'open',
  approve: 'install',
  approved: 'approve',
};

export interface ConnectVisitConfig {
  /** Quanto um aviso passageiro fica à vista. */
  readonly noticeMs: number;
  /** Quanto a aba precisa ter ficado escondida para a volta contar como "fui fazer o passo". */
  readonly awayMs: number;
  /** Depois deste tempo sem avançar, abrir a página recomeça do primeiro passo. */
  readonly keepMs: number;
}

export const CONNECT_VISIT_CONFIG = new InjectionToken<ConnectVisitConfig>('CONNECT_VISIT_CONFIG', {
  providedIn: 'root',
  factory: () => ({ noticeMs: 4_000, awayMs: 1_500, keepMs: 2 * 60 * 60_000 }),
});

interface VisitState {
  readonly phase: ConnectPhase;
  /** Quando a instalação começou: só conta o computador que entrou na conta depois disso. */
  readonly startedAt: number;
  readonly userId: string | null;
  /** O computador que a pessoa aprovou aqui ou confirmou pelo nome; nenhum outro muda os passos. */
  readonly pc: ApprovedPc | null;
  /** Computadores que esta aba já mostrou conectados: recomeçar não os mostra de novo. */
  readonly seen: readonly string[];
}

export const VISIT_KEY = 'uniover.connect-visit';

function fresh(seen: readonly string[] = []): VisitState {
  return { phase: 'start', startedAt: Date.now(), userId: null, pc: null, seen };
}

/** Lê a visita guardada na aba; velha ou fora do formato, começa outra. */
export function readVisit(raw: string | null, now: number, keepMs: number): VisitState | null {
  try {
    const saved = JSON.parse(raw ?? 'null') as (Partial<VisitState> & { at?: number }) | null;
    if (!saved || typeof saved.at !== 'number' || Math.abs(now - saved.at) > keepMs) return null;
    const { phase, startedAt, userId, pc, seen } = saved;
    if (!phase || !Object.hasOwn(PHASE_STEP, phase) || typeof startedAt !== 'number') return null;
    const validPc = typeof pc?.id === 'string' && typeof pc.name === 'string' ? pc : null;
    if (phase === 'connected' && !validPc) return null;
    return {
      phase,
      startedAt,
      userId: typeof userId === 'string' ? userId : null,
      pc: validPc && { id: validPc.id, name: validPc.name },
      seen: Array.isArray(seen) ? seen.filter((id) => typeof id === 'string') : [],
    };
  } catch {
    return null;
  }
}

/**
 * A fase da instalação nesta aba, guardada no `sessionStorage`: recarregar, ou entrar na conta no meio do caminho, volta
 * ao mesmo passo. Sem armazenamento (navegação restrita) a fase vale até a página fechar.
 */
@Injectable()
export class ConnectVisit {
  private readonly config = inject(CONNECT_VISIT_CONFIG);
  private readonly state = signal<VisitState>(this.restore() ?? fresh());
  /** Passos a que a pessoa voltou por conta própria: a volta à aba não a empurra de novo para a frente. */
  private readonly held = new Set<ConnectPhase>();
  private account: string | null = null;

  readonly phase = computed(() => this.state().phase);
  readonly pc = computed(() => this.state().pc);
  readonly startedAt = computed(() => this.state().startedAt);
  readonly canGoBack = computed(() => BACK[this.phase()] !== undefined);

  /** Começa a instalação nesta página, baixando agora (`download`) ou com o arquivo já baixado (`open`). */
  begin(phase: 'download' | 'open'): void {
    this.held.clear();
    const startedAt = this.pc() ? this.startedAt() : Date.now();
    this.update({ phase, startedAt, pc: null, userId: this.account });
  }

  /** O programa já está instalando neste computador, mesmo que esta aba não tenha passado pelos passos anteriores. */
  installing(): void {
    this.held.clear();
    this.update({ phase: 'install', pc: null });
  }

  next(): void {
    const phase = NEXT[this.phase()];
    if (phase) this.update({ phase });
  }

  back(): void {
    const phase = BACK[this.phase()];
    if (!phase) return;
    this.held.add(phase);
    this.update({ phase });
  }

  /** A pessoa saiu da aba e voltou: baixou o arquivo ou abriu o programa. Dali em diante a página não tem como saber. */
  returned(awayMs: number): boolean {
    const phase = this.phase();
    if (awayMs < this.config.awayMs || this.held.has(phase)) return false;
    if (phase !== 'download' && phase !== 'open') return false;
    this.next();
    return true;
  }

  approved({ id, name }: ApprovedPc): void {
    this.update({ phase: 'approved', pc: { id, name } });
  }

  connected({ id, name }: ApprovedPc): void {
    this.update({ phase: 'connected', pc: { id, name }, seen: [...this.state().seen, id] });
  }

  /**
   * A conta aberta agora (`null` sem conta). Outra conta começa do zero; a mesma, voltando, continua de onde parou. Sem
   * conta o passo fica, mas o computador sai. Diz se recomeçou.
   */
  belongsTo(userId: string | null): boolean {
    this.account = userId;
    const { pc, phase, userId: before } = this.state();
    if (userId === null) {
      const step = phase === 'connected' ? 'start' : phase === 'approved' ? 'approve' : phase;
      if (pc) this.update({ phase: step, pc: null });
      return false;
    }
    if (before === userId) return false;
    if (before === null) {
      this.update({ userId });
      return false;
    }
    this.held.clear();
    this.update({ ...fresh(), userId });
    return true;
  }

  /** A pessoa vai trocar de conta aqui: o passo fica para quem entrar, e o computador não. */
  release(): void {
    this.update({ userId: null, pc: null });
  }

  /** Volta ao primeiro passo. O computador que ainda não se conectou fica guardado: `begin` conta desde a aprovação dele. */
  restart(): void {
    this.held.clear();
    const { userId, seen, phase, startedAt, pc } = this.state();
    const unfinished = phase !== 'connected' && pc ? { startedAt, pc } : {};
    this.update({ ...fresh(seen), userId, ...unfinished });
  }

  private update(change: Partial<VisitState>): void {
    this.state.update((state) => ({ ...state, ...change }));
    try {
      sessionStorage.setItem(VISIT_KEY, JSON.stringify({ ...this.state(), at: Date.now() }));
    } catch {
      // Sem armazenamento a visita continua só na memória.
    }
  }

  private restore(): VisitState | null {
    try {
      return readVisit(sessionStorage.getItem(VISIT_KEY), Date.now(), this.config.keepMs);
    } catch {
      return null;
    }
  }
}
