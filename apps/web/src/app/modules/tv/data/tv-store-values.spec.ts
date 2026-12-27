import { forbiddenMessage } from './tv-errors';
import { STREAM_EVENTS, TV_TEXT_MAX, forbidden, isValidTvText, parse } from './tv-store-values';
import { TV_STREAM_EVENTS } from './tv-types';

describe('tv store values', () => {
  it('accepts text up to the limit, counted in code points', () => {
    expect(isValidTvText('')).toBe(true);
    expect(isValidTvText('😀'.repeat(TV_TEXT_MAX))).toBe(true);
    expect(isValidTvText('a'.repeat(TV_TEXT_MAX + 1))).toBe(false);
  });

  it('refuses control characters', () => {
    expect(isValidTvText('a\nb')).toBe(false);
    expect(isValidTvText('a\u0085b')).toBe(false);
  });

  it('listens to the TV events and to the connection ones', () => {
    expect(STREAM_EVENTS).toEqual([
      TV_STREAM_EVENTS.state,
      TV_STREAM_EVENTS.shortcuts,
      TV_STREAM_EVENTS.watchdog,
      'open',
      'error',
    ]);
  });

  it('describes a missing permission', () => {
    expect(forbidden()).toEqual({
      kind: 'forbidden',
      message: forbiddenMessage(),
      retryAfterSeconds: null,
      help: 'forbidden',
    });
  });

  it('reads JSON and answers null for anything else', () => {
    expect(parse('{"a":1}')).toEqual({ a: 1 });
    expect(parse('not json')).toBeNull();
  });
});
