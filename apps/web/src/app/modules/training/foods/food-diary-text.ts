import type { SegOption } from '../progress/progress-seg';

export function mealGroups() {
  return [
    { type: 'breakfast' as const, label: $localize`:@@training.food.breakfast:Café da manhã` },
    { type: 'lunch' as const, label: $localize`:@@training.food.lunch:Almoço` },
    { type: 'snack' as const, label: $localize`:@@training.food.snack:Lanche` },
    { type: 'dinner' as const, label: $localize`:@@training.food.dinner:Jantar` },
    { type: 'other' as const, label: $localize`:@@training.food.other:Outros` },
  ];
}

export function entryModes(): readonly SegOption<'food' | 'free'>[] {
  return [
    { id: 'food', label: $localize`:@@training.food.mode-food:Alimento` },
    { id: 'free', label: $localize`:@@training.food.mode-free:Lançamento Livre` },
  ];
}

export const editLabel = (name: string) =>
  $localize`:@@training.food.edit-label:Editar ${name}:name:`;
export const deleteLabel = (name: string) =>
  $localize`:@@training.food.delete-label:Apagar ${name}:name:`;

export function mealError(status: string): string {
  return status === 'storage-full'
    ? $localize`:@@training.food.storage-full:Sem espaço no aparelho para guardar a alteração. Libere espaço e tente de novo.`
    : status === 'not-found'
      ? $localize`:@@training.food.not-found:Este registro não está mais disponível. Atualize a lista e tente de novo.`
      : $localize`:@@training.food.invalid:Confira os campos e os limites indicados e tente novamente.`;
}

export function foodError(status: string): string {
  return status === 'storage-full'
    ? $localize`:@@training.food.storage-full:Sem espaço no aparelho para guardar a alteração. Libere espaço e tente de novo.`
    : $localize`:@@training.food.invalid:Confira os campos e os limites indicados e tente novamente.`;
}
