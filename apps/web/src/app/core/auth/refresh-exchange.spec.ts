import { TestBed } from '@angular/core/testing';

import { networkProblem } from './api-problem';
import { AuthApi } from './auth-api';
import { DEVICE_KEYS } from './device-keys';
import { RefreshExchange } from './refresh-exchange';

const TOKENS = { accessToken: 'jwt', expiresIn: 600 };
const CHALLENGE = { challenge: 'id.nonce', familyId: 'family', expiresIn: 120 };
const NOT_ROTATED = { challenge: null, familyId: null, expiresIn: 0 };

describe('RefreshExchange after an abrupt close', () => {
  const api = { refresh: vi.fn(), refreshChallenge: vi.fn() };
  const deviceKeys = {
    create: vi.fn(),
    hasKey: vi.fn(),
    publicKey: vi.fn(),
    sign: vi.fn(),
    discard: vi.fn(),
  };

  /** A new page: memory starts over, the device storage stays. */
  function openPage(): RefreshExchange {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        { provide: AuthApi, useValue: api },
        { provide: DEVICE_KEYS, useValue: deviceKeys },
      ],
    });
    return TestBed.inject(RefreshExchange);
  }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    localStorage.clear();
    for (const fn of [...Object.values(api), ...Object.values(deviceKeys)]) fn.mockReset();
    deviceKeys.hasKey.mockResolvedValue(true);
    deviceKeys.publicKey.mockResolvedValue(null);
    deviceKeys.discard.mockResolvedValue(undefined);
    deviceKeys.sign.mockResolvedValue('signature');
    api.refresh.mockResolvedValue(TOKENS);
    api.refreshChallenge.mockResolvedValue(CHALLENGE);
  });

  afterEach(() => {
    vi.useRealTimers();
    localStorage.clear();
  });

  it('proves the device on a start right after a renewal', async () => {
    await openPage().refreshOnce(0);
    expect(api.refreshChallenge).not.toHaveBeenCalled();

    vi.advanceTimersByTime(5_000);
    await openPage().refreshOnce(0);

    expect(api.refreshChallenge).toHaveBeenCalledTimes(1);
    expect(api.refresh).toHaveBeenLastCalledWith({ challenge: 'id.nonce', proof: 'signature' });
  });

  it('asks for nothing extra once the cookie has had time to be written', async () => {
    await openPage().refreshOnce(0);

    vi.advanceTimersByTime(60_000);
    await openPage().refreshOnce(0);

    expect(api.refreshChallenge).not.toHaveBeenCalled();
    expect(api.refresh).toHaveBeenLastCalledWith();
  });

  it('keeps the doubt open when the answer is lost on a start inside the window', async () => {
    await openPage().refreshOnce(0);
    api.refreshChallenge.mockResolvedValue(NOT_ROTATED);
    api.refresh.mockRejectedValueOnce(networkProblem());
    await expect(openPage().refreshOnce(0)).rejects.toBeDefined();

    vi.advanceTimersByTime(3_600_000);
    api.refreshChallenge.mockClear();
    await openPage().refreshOnce(0);

    expect(api.refreshChallenge).toHaveBeenCalledTimes(1);
  });
});
