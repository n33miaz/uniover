import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { networkProblem } from './api-problem';
import { AuthApi } from './auth-api';
import { AUTH_CONFIG, AuthService } from './auth.service';
import { DEVICE_KEYS } from './device-keys';
import { REFRESH_MARKER } from './refresh-marker';

const TOKENS = { accessToken: 'jwt', expiresIn: 600 };

describe('AuthService around the cookie write delay', () => {
  const api = { login: vi.fn(), refresh: vi.fn(), refreshChallenge: vi.fn(), me: vi.fn() };
  const deviceKeys = {
    create: vi.fn(),
    hasKey: vi.fn(),
    publicKey: vi.fn(),
    sign: vi.fn(),
    discard: vi.fn(),
  };

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    localStorage.clear();
    for (const fn of [...Object.values(api), ...Object.values(deviceKeys)]) fn.mockReset();
    deviceKeys.hasKey.mockResolvedValue(false);
    deviceKeys.publicKey.mockResolvedValue(null);
    deviceKeys.discard.mockResolvedValue(undefined);
    api.login.mockResolvedValue(TOKENS);
    api.me.mockRejectedValue(networkProblem());
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: AuthApi, useValue: api },
        { provide: DEVICE_KEYS, useValue: deviceKeys },
      ],
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    localStorage.clear();
  });

  it('doubts the cookie of a sign-in until the browser had time to write it', async () => {
    await TestBed.inject(AuthService).login('a@b.c', 'x');

    expect(TestBed.inject(REFRESH_MARKER).isSet()).toBe(true);
    expect(TestBed.inject(REFRESH_MARKER).isPending()).toBe(false);
  });

  it('keeps the quick retry for an answer lost right after a renewal', async () => {
    const auth = TestBed.inject(AuthService);
    api.refresh.mockResolvedValueOnce(TOKENS);
    await auth.init();
    api.refresh.mockRejectedValueOnce(networkProblem()).mockResolvedValue(TOKENS);
    api.refreshChallenge.mockResolvedValue({ challenge: null, familyId: null, expiresIn: 0 });

    expect(await auth.renew()).toBe('unavailable');
    const wait = TestBed.inject(AUTH_CONFIG).lostResponseRetryMs;
    await vi.advanceTimersByTimeAsync(wait - 1);
    // Not before the server stops taking the old cookie for another tab rotating it.
    expect(api.refresh).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);

    expect(api.refresh).toHaveBeenCalledTimes(3);
  });
});
