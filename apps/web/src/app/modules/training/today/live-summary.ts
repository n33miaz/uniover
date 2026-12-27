import type { CatalogRepository } from '../data/catalog/catalog-repository';
import type { LocalExercise } from '../data/catalog/exercise';
import type { RoutineRepository } from '../data/routines/routine-repository';
import type { LocalSession, LocalSet } from '../data/sessions/session';
import type { SessionRepository } from '../data/sessions/session-repository';
import { type SessionSummary, sessionSummary } from '../domain/session/session-plan';
import type { ExerciseHistory } from './exercise-history';
import { type RecordLine, recordLines } from './live-record-state';

/** O resumo ao terminar: tudo o que a tela mostra, lido do banco local. */
export interface SummaryData {
  readonly session: LocalSession;
  /** Nome da rotina; `null` no treino livre. */
  readonly routineName: string | null;
  readonly summary: SessionSummary;
  readonly records: readonly RecordLine[];
  readonly sets: readonly LocalSet[];
  readonly exercises: ReadonlyMap<string, LocalExercise>;
}

/** De onde o resumo é lido: os repositórios do banco local e o histórico dos exercícios. */
export interface SummarySources {
  readonly sessions: SessionRepository;
  readonly routines: RoutineRepository;
  readonly catalog: CatalogRepository;
  readonly history: ExerciseHistory;
}

/** Lê o resumo de um treino encerrado; `null` se ele não existe ou ainda está aberto. */
export async function readSummary(
  { sessions, routines, catalog, history }: SummarySources,
  sessionId: string,
): Promise<SummaryData | null> {
  const session = await sessions.get(sessionId);
  if (session === undefined || session.finishedAt === null) return null;
  const [sets, routine] = await Promise.all([
    sessions.setsOfSession(sessionId),
    session.routineId === null ? undefined : routines.readRaw(session.routineId),
  ]);
  const ids = new Set(sets.map((set) => set.exerciseId));
  const [exercises, past] = await Promise.all([
    exercisesById(catalog, ids),
    history.before([...ids], sessionId),
  ]);

  const records = recordLines(past, sets, exercises);
  return {
    session,
    routineName: routine?.name ?? null,
    summary: sessionSummary(sets, exercises, session),
    records,
    sets,
    exercises,
  };
}

/** Os exercícios do catálogo local com estes ids; o que não está lá fica de fora. */
export async function exercisesById(
  catalog: CatalogRepository,
  ids: ReadonlySet<string>,
): Promise<Map<string, LocalExercise>> {
  const found = new Map<string, LocalExercise>();
  for (const id of ids) {
    const exercise = await catalog.get(id);
    if (exercise !== undefined) found.set(id, exercise);
  }
  return found;
}
