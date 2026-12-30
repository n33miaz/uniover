import { entryModes, foodError, mealError, mealGroups } from './food-diary-text';

describe('food diary text', () => {
  it('returns all meal groups in order with localized labels', () => {
    const groups = mealGroups();

    expect(groups.map(({ id }) => id)).toEqual([
      'breakfast',
      'lunch',
      'snack',
      'dinner',
      'other',
    ]);
    expect(groups.map(({ label }) => label)).toEqual([
      'Café da manhã',
      'Almoço',
      'Lanche',
      'Jantar',
      'Outros',
    ]);
    expect(groups.every(({ label }) => label.trim().length > 0)).toBe(true);
  });

  it('returns both entry modes in order with localized labels', () => {
    expect(entryModes()).toEqual([
      { id: 'food', label: 'Alimento' },
      { id: 'free', label: 'Lançamento Livre' },
    ]);
  });

  it.each([
    ['storage-full', 'Sem espaço no aparelho'],
    ['not-found', 'não está mais disponível'],
    ['invalid', 'Confira os campos'],
    ['unknown', 'Confira os campos'],
    ['', 'Confira os campos'],
  ])('maps meal status %s to its message', (status, text) => {
    expect(mealError(status)).toContain(text);
  });

  it.each([
    ['storage-full', 'Sem espaço no aparelho'],
    ['not-found', 'Confira os campos'],
    ['invalid', 'Confira os campos'],
    ['unknown', 'Confira os campos'],
    ['', 'Confira os campos'],
  ])('maps food status %s to its message', (status, text) => {
    expect(foodError(status)).toContain(text);
  });
});
