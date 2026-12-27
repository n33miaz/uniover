import type { QueueRuntime } from '../../../../core/offline-queue/queue-ports';
import { uuidV7 } from '../../../../core/offline-queue/uuid-v7';
import type { RoutineModel } from '../../domain/routines/routine-model';
import { normalizeItems } from '../../domain/routines/supersets';
import { validateRoutine } from '../../domain/routines/validate-routine';
import type { TrainingDb } from '../training-db';
import type { RoutineTemplate } from './routine';
import type { PendingWrite } from './routine-commit';

/** As fichas novas de um modelo, prontas para gravar (nenhuma se o catálogo local não tem exercício dele). */
export async function buildTemplateRoutines(
  db: TrainingDb,
  runtime: QueueRuntime,
  template: RoutineTemplate,
  options: { active: boolean; programId: string | null; basePosition: number },
): Promise<{ writes: PendingWrite[]; missing: string[] }> {
  const slugs = [
    ...new Set(template.routines.flatMap((day) => day.items.map((item) => item.exerciseSlug))),
  ];
  // O catálogo de origem vale mais que o importado quando os dois têm o mesmo slug; exercício próprio nunca entra.
  const rows = (await db.exercises.where('slug').anyOf(slugs).toArray())
    .filter((row) => row.source !== 'own' && row.deletedAt === null)
    .sort((a, b) => Number(isSeedSource(b.source)) - Number(isSeedSource(a.source)));
  const idBySlug = new Map<string, string>();
  for (const row of rows) if (!idBySlug.has(row.slug)) idBySlug.set(row.slug, row.id);
  const missing = slugs.filter((slug) => !idBySlug.has(slug));

  const stamp = runtime.now();
  const writes: PendingWrite[] = [];
  for (const day of template.routines) {
    const found = day.items.filter((item) => idBySlug.has(item.exerciseSlug));
    if (found.length === 0) continue;
    const model: RoutineModel = {
      id: uuidV7(),
      name: day.name,
      position: options.basePosition + writes.length,
      active: options.active,
      note: '',
      items: normalizeItems(
        found.map((item, position) => ({
          id: uuidV7(),
          exerciseId: idBySlug.get(item.exerciseSlug)!,
          position,
          targetSets: item.targetSets,
          repMin: item.repMin,
          repMax: item.repMax,
          restSeconds: item.restSeconds,
          supersetGroup: item.supersetGroup,
          note: '',
        })),
      ),
    };
    assertValid(model);
    writes.push({
      written: {
        ...model,
        programId: options.programId,
        weekdays: options.programId === null ? [] : [...day.weekdays],
        updatedAt: stamp,
        clientUpdatedAt: stamp,
        deletedAt: null,
      },
      previous: undefined,
      deleted: false,
    });
  }
  return { writes, missing };
}

export function assertValid(model: RoutineModel): void {
  const issues = validateRoutine(model);
  if (issues.length > 0) {
    throw new TypeError(
      `Rotina inválida: ${issues.map((issue) => `${issue.path} (${issue.code})`).join(', ')}.`,
    );
  }
}

/** Fontes da semente embutida (a do banco de exercícios e a escrita pelo próprio app): valem mais que a importada. */
function isSeedSource(source: string): boolean {
  return source === 'free_exercise_db' || source === 'uniover';
}
