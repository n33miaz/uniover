import { describe, expect, it } from 'vitest';
import { nameForPc } from './pc-files-name';

describe('nameForPc', () => {
  it('normalizes Unicode to NFC', () => {
    expect(nameForPc('Cafe\u0301.txt')).toBe('Café.txt');
  });

  it('replaces Windows forbidden characters and Unicode control characters', () => {
    expect(nameForPc('\\/:*?"<>|')).toBe('_________');
    expect(nameForPc('a\u0000b\u0085c\u009fd')).toBe('a_b_c_d');
  });

  it('strips trailing dots and spaces and uses an underscore for an empty name', () => {
    expect(nameForPc('report...   ')).toBe('report');
    expect(nameForPc('...   ')).toBe('_');
  });

  it.each([
    'CON', 'CONIN$', 'CONOUT$', 'PRN', 'AUX', 'NUL',
    'COM0', 'COM1', 'COM2', 'COM3', 'COM4', 'COM5', 'COM6', 'COM7', 'COM8', 'COM9',
    'LPT0', 'LPT1', 'LPT2', 'LPT3', 'LPT4', 'LPT5', 'LPT6', 'LPT7', 'LPT8', 'LPT9',
    'COM¹', 'LPT²', 'COM³',
  ])('prefixes reserved device name %s, case-insensitively', (device) => {
    const lowerCase = device.toLowerCase();
    for (const suffix of ['', '   ', '.txt', '   .txt']) {
      const expectedSuffix = suffix === '   ' ? '' : suffix;
      expect(nameForPc(`${device}${suffix}`)).toBe(`_${device}${expectedSuffix}`);
      expect(nameForPc(`${lowerCase}${suffix}`)).toBe(`_${lowerCase}${expectedSuffix}`);
    }
  });

  it('leaves names up to 255 characters unchanged', () => {
    const name = `${'a'.repeat(251)}.txt`;
    expect(name).toHaveLength(255);
    expect(nameForPc(name)).toBe(name);
  });

  it('truncates long names to 255 characters while preserving an extension up to 20 characters', () => {
    const extension = `.${'e'.repeat(19)}`;
    const result = nameForPc(`${'a'.repeat(300)}${extension}`);
    expect(result).toBe(`${'a'.repeat(235)}${extension}`);
    expect(result).toHaveLength(255);
  });

  it.each([
    [`${'a'.repeat(256)}.${'e'.repeat(20)}`, 'a'.repeat(255)],
    [`${'a'.repeat(256)}.`, 'a'.repeat(255)],
  ])('ignores overlong or dot-only extensions', (name, expected) => {
    expect(nameForPc(name)).toBe(expected);
  });

  it('does not leave a lone high surrogate at the truncation boundary', () => {
    const name = `${'a'.repeat(250)}😀${'b'.repeat(10)}.txt`;
    expect(nameForPc(name)).toBe(`${'a'.repeat(250)}.txt`);
  });
});
