import type { Choice } from '../body/choice-switch';

export function mealGroups() {
  return [
    { id: 'breakfast' as const, label: $localize`:@@training.food.breakfast:Café da manhã` },
    { id: 'lunch' as const, label: $localize`:@@training.food.lunch:Almoço` },
    { id: 'snack' as const, label: $localize`:@@training.food.snack:Lanche` },
    { id: 'dinner' as const, label: $localize`:@@training.food.dinner:Jantar` },
    { id: 'other' as const, label: $localize`:@@training.food.other:Outros` },
  ];
}

export function entryModes(): readonly Choice<'food' | 'free'>[] {
  return [
    { id: 'food', label: $localize`:@@training.food.mode-food:Alimento` },
    { id: 'free', label: $localize`:@@training.food.mode-free:Lançamento Livre` },
  ];
}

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
