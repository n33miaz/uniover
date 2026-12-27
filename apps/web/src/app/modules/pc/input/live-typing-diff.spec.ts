import {
  PADDING_CHAR,
  PASTE_MIN_CHARS,
  diffText,
  fieldDiff,
  fieldState,
  isLongPaste,
  mergeDiff,
  type TextDiff,
} from './live-typing-diff';

/** What the PC ends up with: the diff erases from the end and types the rest. */
function apply(text: string, diff: TextDiff): string {
  const points = Array.from(text);
  return points.slice(0, points.length - diff.erase).join('') + diff.insert;
}

describe('live typing diff', () => {
  const texts = ['', 'a', 'abc', 'abXc', 'a😀', '😁a', 'hello wrld', 'hello world'];

  it('the diff turns the old text into the new one, for every pair', () => {
    for (const before of texts) {
      for (const after of texts) {
        expect(apply(before, diffText(before, after))).toBe(after);
      }
    }
  });

  it('two diffs merged leave the same text as one after the other', () => {
    for (const first of texts) {
      for (const second of texts) {
        for (const third of texts) {
          const merged = mergeDiff(diffText(first, second), diffText(second, third));
          expect(apply(first, merged)).toBe(third);
        }
      }
    }
  });

  it('the field after the change comes with the diff, ready to be the next "before"', () => {
    const { after } = fieldDiff(fieldState(PADDING_CHAR.repeat(3)), PADDING_CHAR.repeat(2) + 'ab');
    expect(after).toEqual({ typed: 'ab', padding: 2 });
  });

  it('padding that is gone is no erase when the caller says it does not count', () => {
    const before = fieldState(PADDING_CHAR.repeat(3));
    expect(fieldDiff(before, '', false)).toEqual({
      diff: { erase: 0, insert: '' },
      after: { typed: '', padding: 0 },
    });
  });

  it('a paste is a text over the limit or with any kind of line break', () => {
    expect(isLongPaste('a'.repeat(PASTE_MIN_CHARS))).toBe(false);
    expect(isLongPaste('a'.repeat(PASTE_MIN_CHARS + 1))).toBe(true);
    expect(isLongPaste('a\rb')).toBe(true);
    expect(isLongPaste('a\tb')).toBe(false);
  });
});
