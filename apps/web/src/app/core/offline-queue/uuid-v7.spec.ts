import { createUuidV7Generator, isUuid, uuidV7 } from './uuid-v7';

describe('uuidV7', () => {
  it('has the version 7 and variant bits and is a valid UUID', () => {
    const id = uuidV7();
    expect(isUuid(id)).toBe(true);
    expect(id[14]).toBe('7');
    expect('89ab').toContain(id[19]);
  });

  it('encodes the millisecond timestamp in the first 48 bits', () => {
    const ms = 1_760_000_000_123;
    const next = createUuidV7Generator({ now: () => ms, randomBytes: (n) => new Uint8Array(n) });
    const hex = next().replaceAll('-', '').slice(0, 12);
    expect(parseInt(hex, 16)).toBe(ms);
  });

  it('sorts in creation order, also inside the same millisecond and when the clock steps back', () => {
    let ms = 1_760_000_000_000;
    const next = createUuidV7Generator({
      now: () => ms,
      randomBytes: (n) => crypto.getRandomValues(new Uint8Array(n)),
    });
    const ids: string[] = [];
    for (let i = 0; i < 200; i++) ids.push(next()); // todos no mesmo milissegundo
    ms += 5;
    for (let i = 0; i < 50; i++) ids.push(next());
    ms -= 3_000; // relógio que recuou: a ordem continua
    for (let i = 0; i < 50; i++) ids.push(next());

    expect([...ids].sort()).toEqual(ids);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('keeps the order even when the counter overflows inside one millisecond', () => {
    const next = createUuidV7Generator({
      now: () => 1_760_000_000_000,
      randomBytes: (n) => new Uint8Array(n),
    });
    const ids = Array.from({ length: 5_000 }, () => next());
    expect([...ids].sort()).toEqual(ids);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('does not accept text that is not a UUID', () => {
    expect(isUuid('nao-e-uuid')).toBe(false);
    expect(isUuid('')).toBe(false);
  });
});

describe('isUuid', () => {
  it.each([
    ['lower case', '0199c0de-1a2b-7c3d-8e4f-5a6b7c8d9e0f'],
    ['upper case', '0199C0DE-1A2B-7C3D-8E4F-5A6B7C8D9E0F'],
    ['mixed case', '0199c0DE-1A2b-7C3d-Be4F-5a6B7c8D9e0F'],
  ])('accepts a well-formed UUID in %s', (_, value) => {
    expect(isUuid(value)).toBe(true);
  });

  it.each([
    ['no separators', '0199c0de1a2b7c3d8e4f5a6b7c8d9e0f'],
    ['underscores as separators', '0199c0de_1a2b_7c3d_8e4f_5a6b7c8d9e0f'],
    ['spaces as separators', '0199c0de 1a2b 7c3d 8e4f 5a6b7c8d9e0f'],
    ['one missing separator', '0199c0de1a2b-7c3d-8e4f-5a6b7c8d9e0f'],
    ['a shifted separator', '0199c0d-e1a2b-7c3d-8e4f-5a6b7c8d9e0f'],
    ['a doubled separator', '0199c0de--1a2b-7c3d-8e4f-5a6b7c8d9e0f'],
    ['one digit too few', '0199c0de-1a2b-7c3d-8e4f-5a6b7c8d9e0'],
    ['one digit too many', '0199c0de-1a2b-7c3d-8e4f-5a6b7c8d9e0f0'],
    ['a short first group', '199c0de-1a2b-7c3d-8e4f-5a6b7c8d9e0f'],
    ['a long middle group', '0199c0de-1a2bb-7c3d-8e4f-5a6b7c8d9e0f'],
    ['a missing group', '0199c0de-1a2b-7c3d-5a6b7c8d9e0f'],
    ['a non-hexadecimal letter', '0199c0de-1a2b-7c3d-8e4f-5a6b7c8d9e0g'],
    ['surrounding braces', '{0199c0de-1a2b-7c3d-8e4f-5a6b7c8d9e0f}'],
    ['a URN prefix', 'urn:uuid:0199c0de-1a2b-7c3d-8e4f-5a6b7c8d9e0f'],
    ['a leading space', ' 0199c0de-1a2b-7c3d-8e4f-5a6b7c8d9e0f'],
    ['a trailing space', '0199c0de-1a2b-7c3d-8e4f-5a6b7c8d9e0f '],
    ['a leading tab', '\t0199c0de-1a2b-7c3d-8e4f-5a6b7c8d9e0f'],
    ['a trailing line break', '0199c0de-1a2b-7c3d-8e4f-5a6b7c8d9e0f\n'],
  ])('rejects a value with %s', (_, value) => {
    expect(isUuid(value)).toBe(false);
  });
});
