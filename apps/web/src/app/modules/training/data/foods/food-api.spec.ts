import { FOOD_SEARCH_PATH, foodPath } from './food-api';

describe('food API paths', () => {
  it.each([
    ['a/b', 'a%2Fb'],
    ['a?b=1&c', 'a%3Fb%3D1%26c'],
    ['a#b', 'a%23b'],
    ['a%2Fb', 'a%252Fb'],
    ['a b+c', 'a%20b%2Bc'],
  ])('keeps the record id %s in one path segment', (id, segment) => {
    expect(foodPath(id)).toBe(`/api/v1/training/foods/${segment}`);
  });

  it('does not let a record id reach the catalog search', () => {
    expect(foodPath('off/search')).not.toBe(FOOD_SEARCH_PATH);
  });
});
