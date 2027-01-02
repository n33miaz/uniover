import '@angular/compiler';
import { HttpErrorResponse } from '@angular/common/http';
import { describe, expect, it } from 'vitest';
import { FOLLOWS_JOINED, TV_JOINED_PROBLEM, joinedInto } from './tv-join';

function refused(error: unknown): HttpErrorResponse {
  return new HttpErrorResponse({ status: 404, error });
}

const joinedType = 'https://uniover.app/problems/tv-joined';

describe('tv join constants', () => {
  it('asks to follow joined records', () => {
    expect(FOLLOWS_JOINED).toEqual({ followsJoined: 'true' });
  });

  it('names the problem of a joined record', () => {
    expect(TV_JOINED_PROBLEM).toBe('tv-joined');
  });
});

describe('joinedInto', () => {
  it.each([joinedType, 'tv-joined'])('returns the tv id for the type %s', (type) => {
    expect(joinedInto(refused({ type, tvId: 'tv-2' }))).toBe('tv-2');
  });

  it.each([
    ['null', null],
    ['undefined', undefined],
    ['an Error', new Error('tv-joined')],
    ['a plain object', { status: 404, error: { type: joinedType, tvId: 'tv-2' } }],
  ])('returns null for %s', (_label, error) => {
    expect(joinedInto(error)).toBeNull();
  });

  it.each([
    ['a different type', { type: 'https://uniover.app/problems/tv-not-found', tvId: 'tv-2' }],
    ['no type', { tvId: 'tv-2' }],
    ['a null body', null],
    ['a text body', 'tv-joined'],
  ])('returns null for a response with %s', (_label, body) => {
    expect(joinedInto(refused(body))).toBeNull();
  });

  it.each([
    ['missing', {}],
    ['null', { tvId: null }],
    ['a number', { tvId: 2 }],
    ['an object', { tvId: { id: 'tv-2' } }],
  ])('returns null when the tv id is %s', (_label, extra) => {
    expect(joinedInto(refused({ type: joinedType, ...extra }))).toBeNull();
  });
});
