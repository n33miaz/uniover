import { EXERCISES_PATH, exercisePath, exerciseStepPath } from './catalog-api';

describe('catalog API paths', () => {
  it('builds the API paths in one place, always under /api/', () => {
    expect(EXERCISES_PATH).toBe('/api/v1/training/exercises');
    expect(exercisePath('abc')).toBe('/api/v1/training/exercises/abc');
    expect(exerciseStepPath('abc')).toBe('/api/v1/training/exercises/abc/step');
    expect(exercisePath('a/b')).toBe('/api/v1/training/exercises/a%2Fb');
  });

  it('keeps reserved characters in an exercise id inside its path segment', () => {
    const id = 'a /?#%&';
    const encoded = `${EXERCISES_PATH}/a%20%2F%3F%23%25%26`;

    expect(exercisePath(id)).toBe(encoded);
    expect(exerciseStepPath(id)).toBe(`${encoded}/step`);
  });
});
