import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { UnsavedWork } from '../../../core/pwa/unsaved-work';
import { TvShareSecret } from './tv-share-secret';

@Component({ template: '' })
class Blank {}

const SECRET = 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_abcde';

describe('TvShareSecret', () => {
  let secret: TvShareSecret;
  let unsaved: UnsavedWork;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideRouter([{ path: '**', component: Blank }])],
    });
    secret = TestBed.inject(TvShareSecret);
    unsaved = TestBed.inject(UnsavedWork);
  });

  it('holds automatic reloads only while a secret waits', () => {
    expect(unsaved.hasUnsaved()).toBe(false);
    secret.keep(SECRET);
    expect(unsaved.reasons()).toEqual(['secret']);
    secret.forget();
    expect(secret.read()).toBeNull();
    expect(unsaved.hasUnsaved()).toBe(false);
  });

  it.each([
    '/entrar?next=%2Ftv%2Fconvite',
    '/boas-vindas?next=%2Ftv%2Fconvite',
    '/recuperar-senha',
    '/tv/convite',
  ])('waits through %s', async (url) => {
    secret.keep(SECRET);
    await TestBed.inject(Router).navigateByUrl(url);
    expect(secret.read()).toBe(SECRET);
  });

  it.each(['/', '/tv', '/compras'])('is dropped when the person leaves to %s', async (url) => {
    const router = TestBed.inject(Router);
    await router.navigateByUrl('/entrar');
    secret.keep(SECRET);
    await router.navigateByUrl(url);
    expect(secret.read()).toBeNull();
  });
});
