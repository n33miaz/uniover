import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { UnsavedWork } from '../../../core/pwa/unsaved-work';
import { type PcLink, PcShareLinkInHand, readPcLink } from './pc-share-link';

const SECRET = 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_abcde';

function encode(text: string): string {
  return btoa(String.fromCharCode(...new TextEncoder().encode(text)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

describe('readPcLink', () => {
  it.each([20, 64])('takes a secret of %i characters', (length) => {
    const secret = 'a'.repeat(length);
    expect(readPcLink(secret, 60)).toEqual({ secret, about: null });
  });

  it.each([
    '',
    'a'.repeat(19),
    'a'.repeat(65),
    `${SECRET}.`,
    `${SECRET}.e30.e30`,
    `${SECRET}.e30=`,
    `#${SECRET}`,
    `${SECRET} `,
  ])('refuses %j as a link', (fragment) => {
    expect(readPcLink(fragment, 60)).toBeNull();
  });

  it('reads accented names written in the URL alphabet of Base64', () => {
    const about = encode(JSON.stringify({ pc: '>>>???ção', owner: 'Zoë', scopes: ['screen'] }));
    expect(about).toMatch(/-/);
    expect(about).toMatch(/_/);
    expect(readPcLink(`${SECRET}.${about}`, 60)?.about).toEqual({
      pc: '>>>???ção',
      owner: 'Zoë',
      scopes: ['control', 'screen'],
    });
  });

  it.each([
    'not json',
    '"text"',
    '[]',
    '{"pc":"Mesa"}',
    '{"owner":"Alice"}',
    '{"pc":1,"owner":"Alice"}',
    '{"pc":"Mesa","owner":["Alice"]}',
    '{"pc":" \\n\\t ","owner":"Alice"}',
  ])('keeps the secret and says nothing about %s', (text) => {
    expect(readPcLink(`${SECRET}.${encode(text)}`, 60)).toEqual({ secret: SECRET, about: null });
  });
});

@Component({ template: '' })
class Blank {}

describe('PcShareLinkInHand', () => {
  const link: PcLink = { secret: SECRET, about: null };
  let hand: PcShareLinkInHand;

  const go = (url: string) => TestBed.inject(Router).navigateByUrl(url);
  const reasons = () => TestBed.inject(UnsavedWork).reasons();

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideRouter([{ path: '**', component: Blank }])],
    });
    hand = TestBed.inject(PcShareLinkInHand);
  });

  it('holds back a reload only while it has a link', () => {
    expect([hand.read(), reasons()]).toEqual([null, []]);
    hand.keep(link);
    expect([hand.read(), reasons()]).toEqual([link, ['secret']]);
    hand.forget();
    expect([hand.read(), reasons()]).toEqual([null, []]);
  });

  it.each(['/pc/convite', '/boas-vindas?next=%2Fpc%2Fconvite', '/entrar/codigo#x'])(
    'keeps the link on the way to accepting it (%s)',
    async (url) => {
      hand.keep(link);
      await go(url);
      expect(hand.read()).toBe(link);
    },
  );

  it.each(['/pc', '/pc/convite/outro', '/compras?next=%2Fpc%2Fconvite'])(
    'drops the link on any other screen (%s)',
    async (url) => {
      hand.keep(link);
      await go(url);
      expect(hand.read()).toBeNull();
    },
  );
});
