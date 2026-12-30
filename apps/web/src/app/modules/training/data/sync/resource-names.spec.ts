import { RESOURCE_NAMES } from './resource-names';

describe('RESOURCE_NAMES', () => {
  it('exposes every stable sync cursor key with its exact value', () => {
    expect(RESOURCE_NAMES).toEqual({
      exercises: 'exercises',
      routines: 'routines',
      program: 'program',
      sessions: 'sessions',
      sets: 'sets',
      goals: 'goals',
      bodyEntries: 'bodyEntries',
      bodyProfile: 'bodyProfile',
      calendarEntries: 'calendarEntries',
    });
  });

  it('keeps every key equal to a unique non-empty string value', () => {
    const keys: string[] = Object.keys(RESOURCE_NAMES);
    const values: string[] = Object.values(RESOURCE_NAMES);

    for (const key of keys) {
      expect(RESOURCE_NAMES[key as keyof typeof RESOURCE_NAMES]).toBe(key);
    }

    expect(values.every((value: string) => value.length > 0)).toBe(true);
    expect(new Set(values).size).toBe(values.length);
  });
});
