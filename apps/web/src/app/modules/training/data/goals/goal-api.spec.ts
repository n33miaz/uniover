import { GOALS_PATH, goalPath } from './goal-api';

describe('goal-api paths', () => {
  it('keeps a kind with spaces and path delimiters in one encoded segment', () => {
    expect(goalPath('goal /?#%& value')).toBe(`${GOALS_PATH}/goal%20%2F%3F%23%25%26%20value`);
  });
});
