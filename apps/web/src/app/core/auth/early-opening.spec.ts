import { Component, inject } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { SessionState } from '../session/session-state';
import { ApiProblem } from './api-problem';
import { AuthApi } from './auth-api';
import { authGuard, visitorGuard } from './auth.guard';
import { AuthService } from './auth.service';
import { DEVICE_KEYS } from './device-keys';
import { REFRESH_MARKER } from './refresh-marker';
import { moduleGuard } from './role.guard';
import { welcomeGuard } from './welcome.guard';

@Component({ template: '<b [textContent]="name()"></b>' })
class Inside {
  protected readonly name = inject(SessionState).displayName;
}
@Component({ template: '<hr />' })
class Outside {}

const USER = { id: 'u1', email: 'a@b.c', displayName: 'Ana', displayNameConfirmed: true };
const never = () => new Promise<never>(() => undefined);

const marker = {
  isSet: () => false,
  isPending: () => false,
  isProving: () => false,
  hasHistory: () => false,
  prove: () => undefined,
  set: () => undefined,
  settle: () => undefined,
  clear: () => undefined,
};
const deviceKeys = {
  hasKey: () => Promise.resolve(false),
  publicKey: () => Promise.resolve(null),
  discard: () => Promise.resolve(),
};

/** An access token whose `sub` is the account. */
const tokenOf = (sub: string) => ({
  accessToken: `x.${btoa(JSON.stringify({ sub }))}.x`,
  expiresIn: 600,
});

describe('opening a device that knows its account', () => {
  const api = { refresh: vi.fn(), me: vi.fn() };
  const shell = [authGuard, welcomeGuard];

  const openPage = () => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        provideRouter([
          { path: 'entrar', component: Outside },
          { path: 'boas-vindas', component: Outside },
          { path: '', pathMatch: 'full', component: Outside, canMatch: [visitorGuard] },
          { path: 'tv', component: Inside, canMatch: [...shell, moduleGuard('tv')] },
          { path: '', component: Inside, canMatch: shell },
        ]),
        { provide: AuthApi, useValue: api },
        { provide: REFRESH_MARKER, useValue: marker },
        { provide: DEVICE_KEYS, useValue: deviceKeys },
      ],
    });
  };
  const visit = async (user: object = USER) => {
    api.refresh.mockResolvedValue(tokenOf('u1'));
    api.me.mockResolvedValue(user);
    openPage();
    await TestBed.inject(AuthService).init();
    openPage();
  };
  const url = () => TestBed.inject(Router).url;
  const text = (harness: RouterTestingHarness) => harness.routeNativeElement?.textContent;

  beforeEach(() => {
    localStorage.clear();
    api.refresh.mockReset();
    api.me.mockReset();
  });
  // An answer that never comes would hold the lock that the pages of this file share.
  beforeEach(() => vi.stubGlobal('navigator', { ...navigator, locks: undefined }));
  afterEach(() => {
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it.each(['/', '/tv'])('shows %s while the server has not answered', async (address) => {
    await visit();
    api.refresh.mockImplementation(never);
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl(address);
    expect(url()).toBe(address);
    expect(text(harness)).toBe('Ana');
    expect(TestBed.inject(SessionState).status()).toBe('pending');
  });

  it('leads to the sign-in page when the server then refuses the session', async () => {
    await visit();
    let refuse!: (error: unknown) => void;
    api.refresh.mockImplementation(() => new Promise((_, reject) => (refuse = reject)));
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl('/tv');
    await vi.waitFor(() => expect(refuse).toBeDefined());
    refuse(new ApiProblem(401, '', 'x'));
    await vi.waitFor(() => expect(url()).toBe('/entrar?next=%2Ftv'));
    expect(TestBed.inject(SessionState).displayName()).toBeNull();
  });

  it('hands the token over without waiting for the account', async () => {
    await visit();
    api.me.mockImplementation(never);
    expect(await TestBed.inject(AuthService).renew()).toBe('renewed');
    expect(TestBed.inject(SessionState).isAuthenticated()).toBe(true);
  });

  it('waits for the account when the session turns out to be of someone else', async () => {
    await visit();
    api.refresh.mockResolvedValue(tokenOf('u2'));
    api.me.mockResolvedValue({ ...USER, id: 'u2', displayName: 'Bia' });
    await TestBed.inject(AuthService).renew();
    expect(TestBed.inject(SessionState).displayName()).toBe('Bia');
  });

  it('keeps a guest out of a module that the last visit did not have', async () => {
    await visit({ ...USER, role: 'guest', permissions: ['module:training'] });
    api.refresh.mockImplementation(never);
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl('/tv');
    expect(url()).toBe('/');
  });

  it('asks the name again on the next opening while it is not chosen', async () => {
    await visit({ ...USER, displayNameConfirmed: false });
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl('/tv');
    expect(url()).toBe('/boas-vindas?next=%2Ftv');
  });

  it('waits for the server after a sign-out', async () => {
    await visit();
    TestBed.inject(SessionState).clear();
    openPage();
    api.refresh.mockRejectedValue(new ApiProblem(401, '', 'x'));
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl('/');
    expect(harness.routeNativeElement?.querySelector('hr')).not.toBeNull();
  });
});
