import { describe, expect, it } from 'vitest';
import { CHANNEL_LISTED_TYPES, parse } from './direct-messages';

describe('the messages of the direct channel', () => {
  it('reads an object with its nested values, unicode and unknown fields', () => {
    const message = { t: 'ready', caps: ['pc.tap.v1'], extra: { text: 'café ✓\n"q"', n: null } };
    expect(parse(JSON.stringify(message))).toEqual(message);
    expect(parse(' \n{"t":"ack"} \t')).toEqual({ t: 'ack' });
    expect(parse('{}')).toEqual({});
  });

  it.each([
    ['nothing', undefined],
    ['a null', null],
    ['a number', 7],
    ['an object already read', { t: 'ack' }],
    ['a binary frame', new TextEncoder().encode('{"t":"ack"}').buffer],
    ['a string object', new String('{"t":"ack"}')],
  ])('refuses %s, which is not text', (_, data) => {
    expect(parse(data)).toBeNull();
  });

  it.each([
    '',
    '   ',
    '{',
    '{"t":"ack",}',
    "{'t':'ack'}",
    '{"t":"ack"}{"t":"ack"}',
    'undefined',
    'NaN',
  ])('refuses the malformed text %j without throwing', (text) => {
    expect(parse(text)).toBeNull();
  });

  it.each(['null', 'true', '0', '"ack"'])('refuses the bare value %s', (text) => {
    expect(parse(text)).toBeNull();
  });

  // A list passes the object check; it names no field, so no reader takes it for a message.
  it('hands a list back as it is, with no message type', () => {
    const got = parse('[{"t":"ack"}]');
    expect(got).toEqual([{ t: 'ack' }]);
    expect(got?.['t']).toBeUndefined();
  });

  it('keeps a __proto__ field as data, without changing any prototype', () => {
    const got = parse('{"__proto__":{"polluted":true}}');
    expect(Object.getPrototypeOf(got)).toBe(Object.prototype);
    expect(got?.['polluted']).toBeUndefined();
    expect(Object.keys(got ?? {})).toEqual(['__proto__']);
  });

  it('sends the newer messages only to an agent that lists them', () => {
    expect([...CHANNEL_LISTED_TYPES].sort()).toEqual([
      'pc.click.v2',
      'pc.pointer.zoom.v1',
      'pc.tap.v1',
      'pc.text.v2',
      'pc.text.v3',
      'pc.volume.v1',
      'tv.key.v3',
      'tv.text.v1',
    ]);
  });
});
