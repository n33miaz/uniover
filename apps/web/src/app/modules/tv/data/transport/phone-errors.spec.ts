import { pairFailureOf } from '../tv-pair';
import { nativeError } from './fake-tv-plugin';
import {
  isAnotherTv,
  nothingSent,
  phoneCommandFailure,
  phoneErrorCode,
  phonePairFailure,
} from './phone-errors';

describe('phoneErrorCode', () => {
  it('reads the code the app rejected with', () => {
    expect(phoneErrorCode(nativeError('not_paired'))).toBe('not_paired');
    expect(phoneErrorCode({ code: 'something new' })).toBe('something new');
  });

  it.each([
    ['null', null],
    ['undefined', undefined],
    ['a text', 'unreachable'],
    ['an error without a code', new Error('unreachable')],
    ['a code that is a number', { code: 7 }],
    ['a code that is null', { code: null }],
  ])('is a plain failure for %s', (_, error) => {
    expect(phoneErrorCode(error)).toBe('failed');
  });
});

/** Every code of the app: the answer of a command, and whether another way may still carry it. */
const COMMAND_CODES: readonly [string, number, string | undefined, boolean][] = [
  ['origin', 502, 'TV_UNREACHABLE', true],
  ['unknown_tv', 502, 'TV_UNREACHABLE', true],
  ['permission', 502, 'TV_UNREACHABLE', true],
  ['no_network', 502, 'TV_UNREACHABLE', true],
  ['unreachable', 502, 'TV_UNREACHABLE', true],
  ['not_paired', 502, 'TV_UNREACHABLE', true],
  ['unsupported', 502, 'unsupported', true],
  ['adb_unauthorized', 502, 'adb_unauthorized', true],
  ['adb_unreachable', 502, 'adb_unreachable', true],
  ['invalid', 502, 'unsupported', false],
  ['rate_limited', 429, undefined, false],
  ['busy', 429, undefined, false],
  ['hidden', 502, 'expired', false],
  ['expired', 502, 'expired', false],
  ['uncertain', 504, undefined, false],
  ['text_changed', 502, 'text_field_closed', false],
  ['failed', 502, 'failed', false],
  ['not_found', 502, 'failed', false],
  ['wrong_code', 502, 'failed', false],
  ['pair_closed', 502, 'failed', false],
  ['cancelled', 502, 'failed', false],
];
/** Codes no version of the app sends today; names of `Object.prototype` must not match anything either. */
const UNKNOWN_CODES = ['', 'something new', 'UNREACHABLE', ' unreachable', 'constructor'];

describe('phoneCommandFailure', () => {
  it.each(COMMAND_CODES)('answers "%s" with %s %s', (code, status, agentError, other) => {
    const failure = phoneCommandFailure(code);
    expect([failure.status, failure.error?.agentError]).toEqual([status, agentError]);
    expect(nothingSent(code)).toBe(other);
  });

  it.each(UNKNOWN_CODES)('never lets the unknown code "%s" be sent again', (code) => {
    const failure = phoneCommandFailure(code);
    expect([failure.status, failure.error?.agentError]).toEqual([502, 'failed']);
    expect(nothingSent(code)).toBe(false);
  });
});

describe('phonePairFailure', () => {
  it.each([
    ['busy', 429, undefined, 'wait'],
    ['rate_limited', 429, undefined, 'wait'],
    ['wrong_code', 502, 'invalid_code', 'code'],
    ['pair_closed', 502, 'pair_closed', 'code'],
    ['cancelled', 502, 'pair_closed', 'code'],
    ['not_found', 502, 'pair_closed', 'code'],
    ['unreachable', 502, 'tv_unreachable', 'unreachable'],
    ['no_network', 502, 'tv_unreachable', 'unreachable'],
    ['permission', 502, 'tv_unreachable', 'unreachable'],
    ['origin', 502, 'failed', 'failed'],
    ['unsupported', 502, 'failed', 'failed'],
    ['failed', 502, 'failed', 'failed'],
  ])('answers "%s" with %s %s, which the screen reads as "%s"', (code, status, agent, read) => {
    const failure = phonePairFailure(code);
    expect([failure.status, failure.error?.agentError]).toEqual([status, agent]);
    expect(pairFailureOf(failure)).toBe(read);
  });

  it.each(UNKNOWN_CODES)('is a plain failure for the unknown code "%s"', (code) => {
    const failure = phonePairFailure(code);
    expect([failure.status, failure.error?.agentError]).toEqual([502, 'failed']);
    expect(pairFailureOf(failure)).toBe('failed');
  });

  it('keeps apart a TV that is not the one of the record', () => {
    expect(isAnotherTv(phonePairFailure('another_tv'))).toBe(true);
    expect(isAnotherTv(phonePairFailure('failed'))).toBe(false);
    expect(isAnotherTv(new Error('another_tv'))).toBe(false);
    expect(phonePairFailure('tv_off').error).toEqual({ agentError: 'tv_off' });
  });
});
