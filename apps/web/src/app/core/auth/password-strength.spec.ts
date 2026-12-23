import { MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH, checkPassword } from './password-strength';

describe('checkPassword', () => {
  it('treats an empty password as nothing typed yet', () => {
    expect(checkPassword('')).toEqual({ length: 0, meetsMinimum: false, variety: 0, level: 0 });
  });

  it('only the minimum length decides whether the password is enough', () => {
    expect(MIN_PASSWORD_LENGTH).toBe(10);
    expect(checkPassword('a'.repeat(9)).meetsMinimum).toBe(false);
    expect(checkPassword('a'.repeat(10)).meetsMinimum).toBe(true);
    // Variedade não substitui comprimento: curta e cheia de símbolos continua curta.
    const short = checkPassword('Ab1!Ab1!');
    expect(short.meetsMinimum).toBe(false);
    expect(short.level).toBe(1);
  });

  it.each([
    ['curta', 1],
    ['aaaaaaaaaaaa', 1], // cumpre o tamanho, mas é um caractere só repetido
    ['abababababab', 1],
    ['abcdefghij', 2], // o mínimo, só minúsculas
    ['abcdeabcdeabcde', 2], // 14+ caracteres, mas só 5 diferentes
    ['abcdefghijklmn', 3], // comprimento
    ['Abcdefghij1', 3], // variedade
    ['Abcdefghij1!', 3],
    ['Abcdefghijklmn1', 4], // comprimento e variedade
    ['Uma-senha-bem-longa-9!', 4],
  ])('rates %j at level %i', (password, level) => {
    expect(checkPassword(password).level).toBe(level);
  });

  it('counts accented and uppercase letters, digits and symbols as different families', () => {
    expect(checkPassword('çãoçãoçãoção').variety).toBe(1);
    expect(checkPassword('ÁguaDeCoco').variety).toBe(2);
    expect(checkPassword('ÁguaDeCoco1').variety).toBe(3);
    expect(checkPassword('ÁguaDeCoco1!').variety).toBe(4);
  });

  it('measures length the way the API does (UTF-16 units) and survives emoji', () => {
    const check = checkPassword('😀'.repeat(6));
    expect(check.length).toBe(12);
    expect(check.meetsMinimum).toBe(true);
    expect(check.level).toBe(1);
  });

  it.each([
    ['abcdefghi', 1], // 9: one short of the minimum
    ['abcdefghij', 2], // 10: the minimum
    ['abcdefghijklm', 2], // 13
    ['abcdefghijklmn', 3], // 14: first length step
    ['abcdefghijklmnop1', 3], // 17, two families
    ['abcdefghijklmnopq1', 4], // 18: second length step
  ])('steps by length: %j is level %i', (password, level) => {
    expect(checkPassword(password).level).toBe(level);
  });

  it.each([
    ['abcabcabca', 1], // 3 distinct: repeated
    ['abcdabcdab', 2], // 4 distinct: no longer weak
    ['Abc1!Abc1!Abc1!Abc', 2], // 5 distinct: length and variety earn nothing
    ['Abc1!dAbc1!dAbc1!d', 4], // 6 distinct: they count again
  ])('limits repeated characters: %j is level %i', (password, level) => {
    expect(checkPassword(password).level).toBe(level);
  });

  it.each([
    ['abcdefghijklmn', 1, 3],
    ['Abcdefghijklmn', 2, 3],
    ['Abcdefghijklm1', 3, 4],
    ['Abcdefghij1!', 4, 3], // all four families, still short of 14
  ])('weighs mixed classes: %j has %i families and level %i', (password, variety, level) => {
    expect(checkPassword(password)).toMatchObject({ variety, level });
  });

  it('keeps whitespace as typed and counts it as a symbol', () => {
    expect(checkPassword(' '.repeat(9))).toEqual({
      length: 9,
      meetsMinimum: false,
      variety: 1,
      level: 1,
    });
    expect(checkPassword(' '.repeat(10))).toEqual({
      length: 10,
      meetsMinimum: true,
      variety: 1,
      level: 1,
    });
    // No trimming: the surrounding spaces are part of the length.
    expect(checkPassword('   abcd   ')).toMatchObject({ length: 10, variety: 2 });
  });

  it.each([
    ['ideograms as lowercase', '一二三四五六七八九十', 1],
    ['modifier letters as lowercase', 'ʰʲʷʸ', 1],
    ['title case as uppercase', 'ǅǈǋǲa', 2],
    ['non-Latin digits as numbers', 'abc١٢٣', 2],
    ['combining marks as symbols', 'a\u0301', 2],
  ])('classifies %s', (_case, password, variety) => {
    expect(checkPassword(password).variety).toBe(variety);
  });

  it('counts emoji by code point for repetition and by UTF-16 unit for length', () => {
    expect(checkPassword('😀😁😂🤣').meetsMinimum).toBe(false); // 8 units
    expect(checkPassword('😀😁😂😀😁')).toMatchObject({ length: 10, level: 1 }); // 3 distinct
    expect(checkPassword('😀😁😂🤣😀')).toMatchObject({ length: 10, level: 2 }); // 4 distinct
  });

  it('does not cap the input: the maximum is left to the form and the API', () => {
    expect(MAX_PASSWORD_LENGTH).toBe(256);
    expect(checkPassword('a'.repeat(MAX_PASSWORD_LENGTH + 1))).toMatchObject({
      length: 257,
      meetsMinimum: true,
    });
  });
});
