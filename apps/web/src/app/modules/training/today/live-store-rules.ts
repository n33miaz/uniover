import type { RoutineItemModel } from '../domain/routines/routine-model';
import type { LiveEntry, LiveFocus, LivePlan } from './live-plan';

/** As regras do treino ao vivo sobre o plano já montado: funções puras, sem estado (quem guarda é o `LiveStore`). */

/**
 * A série em foco, ao ser gravada, fecha o exercício? Só a última série da meta fecha; numa supersérie o exercício só
 * fecha quando a rodada do par inteiro fecha (os outros do grupo já cumpriram a meta, ou foram pulados).
 */
export function closesExercise(
  focus: LiveFocus | null,
  entries: readonly LiveEntry[],
  items: readonly RoutineItemModel[],
): boolean {
  if (focus === null || focus.itemId === null || focus.targetSets === null || focus.extra) {
    return false;
  }
  if (focus.setNumber < focus.targetSets) return false;
  if (focus.supersetGroup === null) return true;
  return items
    .filter((item) => item.supersetGroup === focus.supersetGroup && item.id !== focus.itemId)
    .every((item) => {
      const entry = entries.find((candidate) => candidate.itemId === item.id);
      return (
        entry === undefined || entry.skipped || entry.finished || entry.doneSets >= item.targetSets
      );
    });
}

/** A linha do plano ainda aceita outro exercício no lugar? Um substituto que já tem série não sai mais. */
export function canSwapEntry(
  entry: LiveEntry | undefined,
  sets: readonly { readonly exerciseId: string }[],
): boolean {
  return (
    entry != null &&
    entry.itemId !== null &&
    !entry.finished &&
    !entry.skipped &&
    (entry.targetSets === null || entry.doneSets < entry.targetSets) &&
    (!entry.swapped || !sets.some((set) => set.exerciseId === entry.exerciseId))
  );
}

/** O exercício já é o de outra linha do plano (o previsto ou o substituto)? */
export function isInPlan(entries: readonly LiveEntry[], key: string, exerciseId: string): boolean {
  return entries.some(
    (candidate) =>
      candidate.key !== key &&
      (candidate.planExerciseId === exerciseId || candidate.exerciseId === exerciseId),
  );
}

/** Depois de uma série: a linha escolhida segue em foco até as séries dela acabarem; depois a tela volta ao plano. */
export function choiceIsOver(plan: LivePlan, chosen: string): boolean {
  const entry = plan.entries.find((candidate) => candidate.key === chosen);
  // Na supersérie o foco segue o par (a outra metade da rodada), então a escolha só vale para a primeira série.
  const inSuperset = (plan.focus?.supersetGroup ?? null) !== null;
  return (
    inSuperset ||
    (entry?.itemId != null && entry.targetSets !== null && entry.doneSets >= entry.targetSets)
  );
}
