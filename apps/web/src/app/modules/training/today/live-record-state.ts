import { signal } from '@angular/core';
import type { LocalExercise } from '../data/catalog/exercise';
import type { LocalSession, LocalSet } from '../data/sessions/session';
import { type LiveRecords, detectLiveRecords } from '../domain/progress/records';
import { coalesced, quiet } from './coalesce';
import type { ExerciseHistory } from './exercise-history';
import { type SessionRecord, type SessionSet, recordsBySet, sessionRecords } from './records-view';

export interface RecordLine {
  readonly exerciseName: string;
  readonly kind: SessionRecord['kind'];
  readonly previousKg: number;
  readonly valueKg: number;
  readonly reps: number;
}

export function toProgress(set: LocalSet): SessionSet {
  return {
    id: set.id,
    exerciseId: set.exerciseId,
    sessionId: set.sessionId,
    setType: set.setType,
    weightKg: set.weightKg,
    reps: set.reps,
    completedAt: set.completedAt,
    position: set.position,
  };
}

/** As linhas de recorde do resumo, com o nome de cada exercício. */
export function recordLines(
  past: Parameters<typeof sessionRecords>[0],
  sets: readonly LocalSet[],
  exercises: ReadonlyMap<string, LocalExercise>,
): RecordLine[] {
  return sessionRecords(past, sets.map(toProgress)).map((record) => ({
    exerciseName: exercises.get(record.exerciseId)?.name ?? '',
    kind: record.kind,
    previousKg: record.previousKg,
    valueKg: record.valueKg,
    reps: record.reps,
  }));
}

/** Os recordes do treino ao vivo: as estrelas da lista e o aviso da última série concluída. */
export class LiveRecordState {
  /** Que série bateu recorde (a estrela da lista), recalculado a cada leitura. */
  readonly recordFlags = signal<ReadonlyMap<string, LiveRecords>>(new Map());
  /** O recorde que a última série concluída acabou de bater; some quando a pessoa o dispensa ou conclui outra. */
  readonly banner = signal<LiveRecords | null>(null);

  private bannerTicket = 0;
  private bannerSetId: string | undefined;
  private pendingBanner: Promise<void> = Promise.resolve();

  constructor(
    private readonly history: ExerciseHistory,
    private readonly session: () => LocalSession | undefined,
    private readonly sets: () => readonly LocalSet[],
  ) {}

  /** Recalcula que séries bateram recorde (uma leitura por vez). */
  readonly loadFlags = coalesced(quiet(() => this.readFlags()));

  private async readFlags(): Promise<void> {
    const session = this.session();
    const sets = this.sets();
    const ids = [...new Set(sets.map((set) => set.exerciseId))];
    if (session === undefined || ids.length === 0) {
      this.recordFlags.set(new Map());
      return;
    }
    const past = await this.history.before(ids, session.id);
    this.recordFlags.set(recordsBySet(past, sets.map(toProgress)));
  }

  /** Calcula o aviso de recorde da série nova sem segurar quem chamou. */
  announce(
    exerciseId: string,
    sessionId: string,
    earlier: readonly SessionSet[],
    set: SessionSet,
  ): void {
    this.pendingBanner = this.updateBanner(exerciseId, sessionId, earlier, set);
  }

  /** O aviso de recorde que ainda está sendo calculado. */
  settled(): Promise<void> {
    return this.pendingBanner;
  }

  /** Recorde: a série nova contra tudo o que veio antes dela (histórico e séries anteriores deste treino). */
  private async updateBanner(
    exerciseId: string,
    sessionId: string,
    earlier: readonly SessionSet[],
    set: SessionSet,
  ): Promise<void> {
    const ticket = ++this.bannerTicket;
    this.bannerSetId = set.id;
    try {
      const past = (await this.history.before([exerciseId], sessionId)).get(exerciseId) ?? [];
      if (ticket !== this.bannerTicket) return;
      const found = detectLiveRecords([...past, ...earlier], set);
      this.banner.set(found.maxWeight !== null || found.oneRepMax !== null ? found : null);
    } catch {
      // Sem o histórico não há como comparar: o aviso de recorde simplesmente não aparece.
    }
  }

  /** O aviso de recorde sai junto com a série que o gerou, também o que ainda está sendo calculado. */
  dropBannerOf(setId: string): void {
    if (setId !== this.bannerSetId) return;
    this.bannerTicket++;
    this.banner.set(null);
  }
}
