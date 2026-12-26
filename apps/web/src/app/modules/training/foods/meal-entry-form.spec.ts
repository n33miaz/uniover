import { localFood } from '../data/foods/food-data-test-kit';
import { localMeal } from '../data/meals/meal-data-test-kit';
import { MealEntryForm, mealAt } from './meal-entry-form';

const DAY = '2026-10-08';

const food = localFood('food-a', {
  kcalPer100g: 60,
  proteinPer100g: 4,
  carbsPer100g: 5,
  fatPer100g: 2,
  defaultPortionGrams: 170,
});

const shown = (value: number) => value.toLocaleString('pt-BR', { maximumFractionDigits: 2 });

const scaled = (form: MealEntryForm) => [
  form.scaledKcal(),
  form.scaledProtein(),
  form.scaledCarbs(),
  form.scaledFat(),
];

describe('MealEntryForm', () => {
  it.each([
    [5, 'breakfast'],
    [10, 'breakfast'],
    [11, 'lunch'],
    [14, 'lunch'],
    [15, 'snack'],
    [17, 'snack'],
    [18, 'dinner'],
    [23, 'dinner'],
    [2, 'snack'],
  ])('suggests at %i h the meal %s', (hour, meal) => {
    expect(mealAt(hour)).toBe(meal);
  });

  it('starts, and starts again after a save, at the suggested meal without counting as a change', () => {
    let meal: 'lunch' | 'dinner' = 'lunch';
    const form = new MealEntryForm(() => meal);
    expect(form.mealType()).toBe('lunch');

    meal = 'dinner';
    form.reset();

    expect(form.mealType()).toBe('dinner');
    expect(form.changed()).toBe(false);
  });

  it('has no meal to save in food mode until a food is chosen', () => {
    const form = new MealEntryForm();

    expect(form.mealDraft(DAY)).toBeNull();
  });

  it('starts a chosen food at its default portion and switches back to food mode', () => {
    const form = new MealEntryForm();
    form.mode.set('free');

    form.selectFood(food);

    expect(form.mode()).toBe('food');
    expect(form.mealDraft(DAY)).toEqual({
      foodId: 'food-a',
      grams: 170,
      eatenOn: DAY,
      mealType: 'breakfast',
      eatenAt: null,
      note: '',
    });
  });

  it('starts a food without a default portion at 100 grams', () => {
    const form = new MealEntryForm();
    form.grams.set('40');

    form.selectFood(localFood('food-b', { defaultPortionGrams: null }));

    expect(form.grams()).toBe('100');
  });

  it('stamps the typed time on the chosen day, in device time', () => {
    const form = new MealEntryForm();
    form.selectFood(food);
    form.time.set('07:30');
    form.mealType.set('dinner');

    expect(form.mealDraft(DAY)).toMatchObject({
      eatenAt: new Date(2026, 9, 8, 7, 30).getTime(),
      mealType: 'dinner',
    });
  });

  it.each([
    ['12,5', 12.5],
    ['12.5', 12.5],
    [' 80 ', 80],
    ['', Number.NaN],
    ['   ', Number.NaN],
    ['abc', Number.NaN],
    ['1,234,5', Number.NaN],
  ])('reads the typed quantity %j as %s', (typed, grams) => {
    const form = new MealEntryForm();
    form.selectFood(food);
    form.grams.set(typed);

    expect(form.mealDraft(DAY)).toMatchObject({ grams });
  });

  it('scales the nutrients of the chosen food by the grams, with two decimals at most', () => {
    const form = new MealEntryForm();
    form.selectFood(localFood('food-c', { kcalPer100g: 33.33, proteinPer100g: 4 }));
    form.grams.set('12,5');

    expect(scaled(form)).toEqual([shown(4.17), shown(0.5), shown(0.63), shown(0.25)]);
  });

  it.each(['', '0', '-5', 'abc', 'Infinity'])(
    'shows a dash instead of nutrients for the quantity %j',
    (grams) => {
      const form = new MealEntryForm();
      form.selectFood(food);
      form.grams.set(grams);

      expect(scaled(form)).toEqual(['—', '—', '—', '—']);
    },
  );

  it('shows a dash instead of nutrients while no food is chosen', () => {
    expect(scaled(new MealEntryForm())).toEqual(['—', '—', '—', '—']);
  });

  it('fills a free entry from a saved one and drafts it by name and nutrition', () => {
    const form = new MealEntryForm();
    form.selectFood(food);

    form.useFreeEntry(
      localMeal('meal-a', {
        foodId: null,
        name: 'Prato feito',
        kcal: 650.5,
        proteinG: 30,
        carbG: 0,
        fatG: 12.5,
      }),
    );

    expect(form.mode()).toBe('free');
    expect(form.selectedFood()).toBeNull();
    expect(form.mealDraft(DAY)).toEqual({
      name: 'Prato feito',
      nutrition: { kcal: 650.5, proteinG: 30, carbG: 0, fatG: 12.5 },
      eatenOn: DAY,
      mealType: 'breakfast',
      eatenAt: null,
      note: '',
    });
  });

  it('drafts an own food per 100 grams and clears only those fields', () => {
    const form = new MealEntryForm();
    form.note.set('sem açúcar');
    form.ownName.set('Pão caseiro');
    form.ownBrand.set('Casa');
    form.ownKcal.set('250,5');
    form.ownProtein.set('8');
    form.ownCarbs.set('0');
    form.ownFat.set('');

    expect(form.ownFoodDraft()).toEqual({
      name: 'Pão caseiro',
      brand: 'Casa',
      kcalPer100g: 250.5,
      proteinPer100g: 8,
      carbsPer100g: 0,
      fatPer100g: Number.NaN,
    });

    form.clearOwnFood();

    expect(form.ownFoodDraft()).toEqual({
      name: '',
      brand: '',
      kcalPer100g: Number.NaN,
      proteinPer100g: Number.NaN,
      carbsPer100g: Number.NaN,
      fatPer100g: Number.NaN,
    });
    expect(form.note()).toBe('sem açúcar');
  });

  it.each([
    'mealType',
    'grams',
    'time',
    'note',
    'freeName',
    'freeKcal',
    'freeProtein',
    'freeCarbs',
    'freeFat',
    'ownName',
    'ownBrand',
    'ownKcal',
    'ownProtein',
    'ownCarbs',
    'ownFat',
  ] as const)('counts a change to %s until it is typed back', (name) => {
    const form = new MealEntryForm();
    const field = form[name] as { (): string; set(value: string): void };
    const before = field();

    field.set('dinner');
    expect(form.changed()).toBe(true);

    field.set(before);
    expect(form.changed()).toBe(false);
  });

  it('counts a chosen food as a change, but not the mode alone', () => {
    const form = new MealEntryForm();
    form.mode.set('free');
    expect(form.changed()).toBe(false);

    form.selectFood(food);
    expect(form.changed()).toBe(true);

    form.markClean();
    expect(form.changed()).toBe(false);
  });

  it('empties every field on reset and takes the empty form as clean', () => {
    const form = new MealEntryForm();
    form.selectFood(food);
    form.time.set('07:30');
    form.mealType.set('dinner');
    form.note.set('nota');
    form.freeName.set('livre');
    form.freeKcal.set('1');
    form.freeProtein.set('2');
    form.freeCarbs.set('3');
    form.freeFat.set('4');
    form.ownName.set('próprio');
    form.mode.set('free');
    form.markClean();

    form.reset();

    expect(form.changed()).toBe(false);
    expect(form.selectedFood()).toBeNull();
    expect(form.mode()).toBe('food');
    expect([form.mealType(), form.grams(), form.time(), form.note()]).toEqual([
      'breakfast',
      '100',
      '',
      '',
    ]);
    expect([
      form.freeName(),
      form.freeKcal(),
      form.freeProtein(),
      form.freeCarbs(),
      form.freeFat(),
      form.ownName(),
    ]).toEqual(['', '', '', '', '', '']);
  });
});
