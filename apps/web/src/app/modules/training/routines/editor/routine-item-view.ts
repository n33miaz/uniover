import type { RoutineItemModel } from '../../domain/routines/routine-model';
import type { ItemField } from './routine-draft';

export interface FieldConfig {
  readonly key: ItemField;
  readonly label: string;
  readonly less: string;
  readonly more: string;
  readonly suffix: string;
}

/** Os ajustes de cada exercício, na ordem em que aparecem na linha aberta. */
export function routineItemFields(): readonly FieldConfig[] {
  return [
    {
      key: 'targetSets',
      label: $localize`:@@training.editor.sets:Séries`,
      less: $localize`:@@training.editor.sets-less:Diminuir séries`,
      more: $localize`:@@training.editor.sets-more:Aumentar séries`,
      suffix: '',
    },
    {
      key: 'restSeconds',
      label: $localize`:@@training.editor.rest:Descanso`,
      less: $localize`:@@training.editor.rest-less:Diminuir descanso`,
      more: $localize`:@@training.editor.rest-more:Aumentar descanso`,
      suffix: ' s',
    },
    {
      key: 'repMin',
      label: $localize`:@@training.editor.rep-min:Repetições (mín.)`,
      less: $localize`:@@training.editor.rep-min-less:Diminuir repetições mínimas`,
      more: $localize`:@@training.editor.rep-min-more:Aumentar repetições mínimas`,
      suffix: '',
    },
    {
      key: 'repMax',
      label: $localize`:@@training.editor.rep-max:Repetições (máx.)`,
      less: $localize`:@@training.editor.rep-max-less:Diminuir repetições máximas`,
      more: $localize`:@@training.editor.rep-max-more:Aumentar repetições máximas`,
      suffix: '',
    },
  ];
}

/** A meta resumida da linha fechada. */
export function summaryOfItem(item: RoutineItemModel): string {
  const sets = item.targetSets;
  return sets === 1
    ? $localize`:@@training.editor.summary-one:1 série · ${item.repMin}:min:–${item.repMax}:max: reps · ${item.restSeconds}:rest: s`
    : $localize`:@@training.editor.summary-many:${sets}:sets: séries · ${item.repMin}:min:–${item.repMax}:max: reps · ${item.restSeconds}:rest: s`;
}

export function fieldValueOf(item: RoutineItemModel, field: FieldConfig): string {
  return `${item[field.key]}${field.suffix}`;
}

/** Se o exercício da posição forma supersérie com o seguinte. */
export function isLinkedToNext(items: readonly RoutineItemModel[], index: number): boolean {
  const group = items[index]?.supersetGroup ?? null;
  return group !== null && items[index + 1]?.supersetGroup === group;
}
