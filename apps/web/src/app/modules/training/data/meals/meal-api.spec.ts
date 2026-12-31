import { MEALS_PATH, mealPath } from './meal-api';

describe('meal-api paths', () => {
  it('keeps an ID with URL delimiters in one encoded segment', () => {
    expect(mealPath('meal /?#%& value')).toBe(`${MEALS_PATH}/meal%20%2F%3F%23%25%26%20value`);
  });
});
