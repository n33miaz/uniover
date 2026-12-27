import type { RoutineItemModel } from '../../domain/routines/routine-model';
import { FIELD_RANGE, REST_STEP_SECONDS, type ItemField } from './routine-draft';

export interface FieldConfig {
  readonly key: ItemField;
  readonly label: string;
  /** A unidade, ao lado do nome. */
  readonly hint: string;
  readonly less: string;
  readonly more: string;
  readonly step: number;
  readonly min: number;
  readonly max: number;
  /** Faz parte da faixa de repetições (a que pode ficar invertida). */
  readonly reps: boolean;
}

function field(
  key: ItemField,
  config: Pick<FieldConfig, 'label' | 'less' | 'more'> & Partial<FieldConfig>,
): FieldConfig {
  const [min, max] = FIELD_RANGE[key];
  return { key, hint: '', step: 1, min, max, reps: false, ...config };
}

/** Os ajustes de cada exercício, na ordem em que aparecem no exercício aberto. */
export function routineItemFields(): readonly FieldConfig[] {
  return [
    field('targetSets', {
      label: $localize`:@@training.editor.sets:Séries`,
      less: $localize`:@@training.editor.sets-less:Diminuir séries`,
      more: $localize`:@@training.editor.sets-more:Aumentar séries`,
    }),
    field('repMin', {
      label: $localize`:@@training.editor.rep-min:Repetições (mín.)`,
      less: $localize`:@@training.editor.rep-min-less:Diminuir repetições mínimas`,
      more: $localize`:@@training.editor.rep-min-more:Aumentar repetições mínimas`,
      reps: true,
    }),
    field('repMax', {
      label: $localize`:@@training.editor.rep-max:Repetições (máx.)`,
      less: $localize`:@@training.editor.rep-max-less:Diminuir repetições máximas`,
      more: $localize`:@@training.editor.rep-max-more:Aumentar repetições máximas`,
      reps: true,
    }),
    field('restSeconds', {
      label: $localize`:@@training.editor.rest:Descanso`,
      less: $localize`:@@training.editor.rest-less:Diminuir descanso`,
      more: $localize`:@@training.editor.rest-more:Aumentar descanso`,
      hint: $localize`:@@training.live.duration-hint:segundos`,
      step: REST_STEP_SECONDS,
    }),
  ];
}

/** A meta resumida da linha fechada. */
export function summaryOfItem(item: RoutineItemModel): string {
  const sets = item.targetSets;
  return sets === 1
    ? $localize`:@@training.editor.summary-one:1 série · ${item.repMin}:min:–${item.repMax}:max: reps · ${item.restSeconds}:rest: s`
    : $localize`:@@training.editor.summary-many:${sets}:sets: séries · ${item.repMin}:min:–${item.repMax}:max: reps · ${item.restSeconds}:rest: s`;
}

/** Se o exercício da posição forma supersérie com o seguinte. */
export function isLinkedToNext(items: readonly RoutineItemModel[], index: number): boolean {
  const group = items[index]?.supersetGroup ?? null;
  return group !== null && items[index + 1]?.supersetGroup === group;
}
