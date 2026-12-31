import { FOOD_SOURCES, type FoodDto, resolveFood, toFoodBody, toLocalFood } from './food';
import { foodDto, localFood } from './food-data-test-kit';

const UPDATED_AT = '2026-10-02T10:00:00.000Z';
const CLIENT_UPDATED_AT = '2026-10-01T10:00:00.000Z';

describe('toLocalFood', () => {
  for (const source of FOOD_SOURCES) {
    it(`converts a ${source} response into a local row`, () => {
      const dto = foodDto('food-1', {
        source,
        name: '  Pão   de AÇÚCAR ',
        updatedAt: UPDATED_AT,
        clientUpdatedAt: CLIENT_UPDATED_AT,
      });

      expect(toLocalFood(dto)).toEqual({
        id: 'food-1',
        source,
        sourceRef: null,
        name: '  Pão   de AÇÚCAR ',
        nameKey: 'pao de acucar',
        brand: null,
        barcode: '78912345',
        kcalPer100g: 60,
        proteinPer100g: 4,
        carbsPer100g: 5,
        fatPer100g: 2,
        defaultPortionGrams: 170,
        attribution: 'Open Food Facts, ODbL',
        updatedAt: Date.parse(UPDATED_AT),
        clientUpdatedAt: Date.parse(CLIENT_UPDATED_AT),
        deletedAt: null,
      });
    });
  }

  it('parses numeric text in macros and portion', () => {
    const row = localFood('food-1', {
      kcalPer100g: '61.5',
      proteinPer100g: '4.2',
      carbsPer100g: '5.3',
      fatPer100g: '2.1',
      defaultPortionGrams: '125.5',
    });

    expect(row).toEqual(
      expect.objectContaining({
        kcalPer100g: 61.5,
        proteinPer100g: 4.2,
        carbsPer100g: 5.3,
        fatPer100g: 2.1,
        defaultPortionGrams: 125.5,
      }),
    );
  });

  it('marks a deleted response with its update instant', () => {
    const row = localFood('food-1', { deleted: true, updatedAt: UPDATED_AT });

    expect(row.deletedAt).toBe(Date.parse(UPDATED_AT));
    expect(row.deletedAt).toBe(row.updatedAt);
  });

  for (const [label, value] of [
    ['null', null],
    ['invalid', 'not-a-number'],
  ] as const) {
    it(`defaults ${label} macros to zero`, () => {
      const row = toLocalFood({
        ...foodDto('food-1'),
        kcalPer100g: value,
        proteinPer100g: value,
        carbsPer100g: value,
        fatPer100g: value,
        defaultPortionGrams: value,
      } as FoodDto);

      expect(row).toEqual(
        expect.objectContaining({
          kcalPer100g: 0,
          proteinPer100g: 0,
          carbsPer100g: 0,
          fatPer100g: 0,
          defaultPortionGrams: null,
        }),
      );
    });
  }

  it('falls back to the update instant without a client instant', () => {
    const row = toLocalFood({
      ...foodDto('food-1', { updatedAt: UPDATED_AT }),
      clientUpdatedAt: null,
    } as unknown as FoodDto);

    expect(row.clientUpdatedAt).toBe(Date.parse(UPDATED_AT));
  });

  it('rejects a source outside the known list', () => {
    expect(() => localFood('food-1', { source: 'vendor' })).toThrowError(
      'Unsupported food source: vendor',
    );
  });
});

describe('toFoodBody', () => {
  it('sends the name of a live row', () => {
    const row = localFood('food-1', { brand: 'Marca', clientUpdatedAt: CLIENT_UPDATED_AT });

    expect(toFoodBody(row)).toEqual({
      name: 'Iogurte natural',
      brand: 'Marca',
      barcode: '78912345',
      kcalPer100g: 60,
      proteinPer100g: 4,
      carbsPer100g: 5,
      fatPer100g: 2,
      defaultPortionGrams: 170,
      clientUpdatedAt: CLIENT_UPDATED_AT,
      deleted: false,
    });
  });

  it('sends a tombstone without the name', () => {
    const row = localFood('food-1', { deleted: true, clientUpdatedAt: CLIENT_UPDATED_AT });

    expect(toFoodBody(row)).toEqual(
      expect.objectContaining({
        name: null,
        deleted: true,
        clientUpdatedAt: CLIENT_UPDATED_AT,
      }),
    );
  });
});

describe('resolveFood', () => {
  const older = localFood('food-1', { clientUpdatedAt: CLIENT_UPDATED_AT });
  const newer = localFood('food-1', { clientUpdatedAt: UPDATED_AT });

  it('keeps a newer local row', () => {
    expect(resolveFood(newer, older)).toBe(newer);
  });

  it('takes a newer remote row', () => {
    expect(resolveFood(older, newer)).toBe(newer);
  });

  it('prefers the remote row on a tie', () => {
    const remote = { ...older };

    expect(resolveFood(older, remote)).toBe(remote);
  });
});
