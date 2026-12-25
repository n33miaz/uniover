import { Injectable, computed, inject, linkedSignal } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { PcChoice } from '../../../core/direct/pc-choice';
import { PcHttp } from '../../../core/direct/pc-http';
import { PcAvailability } from '../../../core/modules/pc-availability';

/** O desligamento agendado que espera no PC. */
export interface PcPowerSchedule {
  /** A contagem: é por ela que se cancela, e o desfecho a traz. */
  readonly countdownId: string;
  /** A hora marcada (ISO 8601, UTC). */
  readonly at: string;
}

/** Só um id e uma hora de verdade valem; o resto é "nada agendado" (nunca inventa um agendamento). */
export function parsePcPowerSchedule(raw: unknown): PcPowerSchedule | null {
  if (!raw || typeof raw !== 'object') return null;
  const { countdownId, at } = raw as Record<string, unknown>;
  if (typeof countdownId !== 'string' || countdownId.length === 0) return null;
  if (typeof at !== 'string' || Number.isNaN(Date.parse(at))) return null;
  return { countdownId, at };
}

/**
 * O desligamento agendado do PC em uso, como a API o conta (`schedule` em `/pc/status`): é o agente que diz o que espera nele, então
 * todo celular da pessoa vê o mesmo, e nada fica guardado neste aparelho. Outra conta ou outro PC nunca herda o do anterior.
 */
@Injectable({ providedIn: 'root' })
export class PcPowerSchedules {
  private readonly http = inject(PcHttp);
  private readonly choice = inject(PcChoice);
  private readonly availability = inject(PcAvailability);
  /** De qual conta e PC é o que está aqui. */
  readonly scope = computed(() => `${this.choice.scope()}:${this.availability.inUse() ?? ''}`);
  private readonly held = linkedSignal<string, PcPowerSchedule | null>({
    source: () => this.scope(),
    computation: () => null,
    equal: (a, b) => a?.countdownId === b?.countdownId && a?.at === b?.at,
  });
  /** O último que este aparelho viu e não cancelou: o desfecho dele ainda pode chegar. */
  private readonly seen = linkedSignal<string, string | null>({
    source: () => this.scope(),
    computation: () => null,
  });
  readonly active = this.held.asReadonly();
  readonly lastSeen = this.seen.asReadonly();
  /** As leituras e as mudanças feitas aqui, numeradas: uma leitura que saiu antes de uma mudança não a desfaz. */
  private started = 0;
  private applied = 0;

  /** Relê o agendamento. Sem resposta da API, fica o que estava. */
  async refresh(): Promise<void> {
    const scope = this.scope();
    const order = ++this.started;
    try {
      const body = await firstValueFrom(
        this.http.get<{ agentId?: unknown; schedule?: unknown } | null>('status'),
      );
      if (scope !== this.scope() || order < this.applied) return;
      const pc = this.availability.inUse();
      if (pc !== null && typeof body?.agentId === 'string' && body.agentId !== pc) return;
      this.applied = order;
      this.show(parsePcPowerSchedule(body?.schedule));
    } catch {
      // A tela já diz quando a API não responde.
    }
  }

  /** O PC aceitou este agendamento, pedido em `scope`. */
  accepted(schedule: PcPowerSchedule, scope: string): void {
    if (scope !== this.scope()) return;
    this.applied = ++this.started;
    this.show(schedule);
  }

  /** O agendamento `countdownId` não espera mais (cancelado aqui, trocado, ou com o desfecho já mostrado). */
  ended(countdownId: string): void {
    this.applied = ++this.started;
    if (this.held()?.countdownId === countdownId) this.held.set(null);
    if (this.seen() === countdownId) this.seen.set(null);
  }

  private show(schedule: PcPowerSchedule | null): void {
    this.held.set(schedule);
    if (schedule) this.seen.set(schedule.countdownId);
  }
}
