import { EXERCISES_PATH, exercisePath, exerciseStepPath } from './catalog-api';

describe('catalog API paths', () => {
  it('builds the API paths in one place, always under /api/', () => {
    expect(EXERCISES_PATH).toBe('/api/v1/training/exercises');
    expect(exercisePath('abc')).toBe('/api/v1/training/exercises/abc');
    expect(exerciseStepPath('abc')).toBe('/api/v1/training/exercises/abc/step');
    expect(exercisePath('a/b')).toBe('/api/v1/training/exercises/a%2Fb');
  });
});
