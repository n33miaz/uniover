import { fitText } from './live-text';

describe('fitText', () => {
  const fit = (value: string, max = 200) => fitText(value, value.length, max);

  it('leaves what fits as it is, accents and emoji included', () => {
    for (const text of ['', 'café com pão', '👩‍👧 oi', '😀'.repeat(200)]) {
      expect(fit(text)).toEqual({ text, caret: text.length });
    }
  });

  it('turns line breaks and tabs into spaces, one for each, and drops other control characters', () => {
    expect(fit('um\r\ndois\ntrês\tquatro\u0000\u009f').text).toBe('um dois três quatro');
  });

  it('counts code points and never cuts an emoji in the middle', () => {
    expect(fit('ab😀', 3).text).toBe('ab😀');
    expect(fit('ab😀c', 3).text).toBe('ab😀');
    // A família tem três caracteres Unicode: ou entra inteira ou não entra.
    expect(fit('ab👩‍👧', 4).text).toBe('ab');
  });

  it('cuts what has just come in, before the caret, and keeps what was after it', () => {
    expect(fitText('aaNOVObb', 6, 6)).toEqual({ text: 'aaNObb', caret: 4 });
    expect(fitText('abcdef', 0, 4)).toEqual({ text: 'abcd', caret: 0 });
  });
});
