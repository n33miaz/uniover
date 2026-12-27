import type { LocalRoutine } from './routine';

/** O dia do programa que a ficha representa: programa, nome e dias da semana. */
export function dayKey(row: LocalRoutine): string {
  return JSON.stringify([row.programId, row.name, [...(row.weekdays ?? [])].sort()]);
}

/** Tudo o que a pessoa pode escrever numa ficha, sem os ids nem a posição na sequência. */
export function contentKey(row: LocalRoutine): string {
  const items = row.items.map((item) => [
    item.exerciseId,
    item.targetSets,
    item.repMin,
    item.repMax,
    item.restSeconds,
    item.supersetGroup,
    item.note,
  ]);
  return JSON.stringify([dayKey(row), row.note, items]);
}

/** As cópias a mais de um mesmo dia de programa, cada uma com a que fica (a de menor id). Ligada e desligada não são par. */
export function repeatedCopies(
  rows: readonly LocalRoutine[],
): { readonly kept: LocalRoutine; readonly copy: LocalRoutine }[] {
  const keptByDay = new Map<string, LocalRoutine>();
  const repeated: { kept: LocalRoutine; copy: LocalRoutine }[] = [];
  for (const row of [...rows].sort((a, b) => (a.id < b.id ? -1 : 1))) {
    if (!row.programId) continue;
    const key = JSON.stringify([dayKey(row), row.active]);
    const kept = keptByDay.get(key);
    if (kept === undefined) keptByDay.set(key, row);
    else repeated.push({ kept, copy: row });
  }
  return repeated;
}
