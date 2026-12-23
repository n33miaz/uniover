import { describe, expect, it } from 'vitest';
import { clampShareParam, clampSharePayload, MAX_SHARE_PARAM_LENGTH } from './share-input-limits';

describe('share-input-limits', () => {
  const atLimit = 'a'.repeat(MAX_SHARE_PARAM_LENGTH);

  it('limits each parameter to 4096 characters', () => {
    expect(MAX_SHARE_PARAM_LENGTH).toBe(4096);
  });

  describe('clampShareParam', () => {
    it.each([null, undefined])('returns null for %s', (value) => {
      expect(clampShareParam(value)).toBeNull();
    });

    it.each([
      ['an empty string', ''],
      ['a short string', 'https://example.com/video'],
      ['a string at the limit', atLimit],
    ])('returns %s unchanged', (_label, value) => {
      expect(clampShareParam(value)).toBe(value);
    });

    it('truncates a string one character over the limit', () => {
      const result = clampShareParam(`${atLimit}z`);

      expect(result).toHaveLength(MAX_SHARE_PARAM_LENGTH);
      expect(result).toBe(atLimit);
    });

    it.each([
      ['below', MAX_SHARE_PARAM_LENGTH - 1, MAX_SHARE_PARAM_LENGTH - 1],
      ['at', MAX_SHARE_PARAM_LENGTH, MAX_SHARE_PARAM_LENGTH],
      ['above', MAX_SHARE_PARAM_LENGTH + 10, MAX_SHARE_PARAM_LENGTH],
    ])('cuts plain text %s the limit', (_label, length, expected) => {
      expect(clampShareParam('a'.repeat(length))).toBe('a'.repeat(expected));
    });

    it('drops a whole emoji that crosses the limit', () => {
      const before = 'a'.repeat(MAX_SHARE_PARAM_LENGTH - 1);

      const result = clampShareParam(`${before}😀`);

      expect(result).toBe(before);
      expect(() => encodeURIComponent(result as string)).not.toThrow();
    });

    it('keeps an emoji that ends exactly at the limit', () => {
      const kept = `${'a'.repeat(MAX_SHARE_PARAM_LENGTH - 2)}😀`;

      const result = clampShareParam(`${kept}z`);

      expect(result).toBe(kept);
      expect(() => encodeURIComponent(result as string)).not.toThrow();
    });
  });

  describe('clampSharePayload', () => {
    it('clamps url, text and title independently and keeps the timestamp', () => {
      const url = 'u'.repeat(MAX_SHARE_PARAM_LENGTH);
      const text = 't'.repeat(MAX_SHARE_PARAM_LENGTH);
      const title = 'i'.repeat(MAX_SHARE_PARAM_LENGTH);

      const result = clampSharePayload({
        url: `${url}x`,
        text: `${text}y`,
        title: `${title}z`,
        timestamp: 1_700_000_000_000,
      });

      expect(result).toEqual({ url, text, title, timestamp: 1_700_000_000_000 });
    });

    it('leaves short fields unchanged next to an oversized one', () => {
      const result = clampSharePayload({
        url: 'https://example.com/video',
        text: `${atLimit}z`,
        title: '',
        timestamp: 0,
      });

      expect(result).toStrictEqual({
        url: 'https://example.com/video',
        text: atLimit,
        title: '',
        timestamp: 0,
      });
    });

    describe.each(['url', 'text', 'title'] as const)('%s', (field) => {
      // Two UTF-16 code units per character, so the limit counts code units.
      const astralAtLimit = '😀'.repeat(MAX_SHARE_PARAM_LENGTH / 2);

      it.each([
        ['null', null, null],
        ['empty', '', ''],
        ['exactly at the limit', astralAtLimit, astralAtLimit],
        ['one code unit over the limit', `${atLimit}z`, atLimit],
      ])(
        'handles a value that is %s without touching the other fields',
        (_label, input, output) => {
          const others = { url: 'some url', text: 'some text', title: 'some title', timestamp: 1 };

          const result = clampSharePayload({ ...others, [field]: input });

          expect(result).toStrictEqual({ ...others, [field]: output });
        },
      );
    });

    it('normalizes undefined fields to null', () => {
      const result = clampSharePayload({});

      expect(result).toStrictEqual({
        url: null,
        text: null,
        title: null,
        timestamp: undefined,
      });
    });
  });
});
