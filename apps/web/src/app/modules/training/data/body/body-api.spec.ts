import { BODY_ENTRIES_PATH, bodyEntryPath } from './body-api';

describe('body-api paths', () => {
  it('keeps an id with slash, plus and space as one encoded segment', () => {
    expect(bodyEntryPath('a/b+c d')).toBe(`${BODY_ENTRIES_PATH}/a%2Fb%2Bc%20d`);
  });
});
