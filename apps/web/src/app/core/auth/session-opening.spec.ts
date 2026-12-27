import { ApiProblem, networkProblem, problemFrom } from './api-problem';
import { DEVICE_KEY_HEADER, DeviceKeys, PendingDeviceKey } from './device-keys';
import { SessionOpening } from './session-opening';
import { SignOutMark } from './sign-out-mark';

describe('SessionOpening', () => {
  function setup() {
    let created = 0;
    const commit = vi.fn(() => Promise.resolve());
    const create = vi.fn((): Promise<PendingDeviceKey> =>
      Promise.resolve({ publicKey: `key-${++created}`, commit } as PendingDeviceKey),
    );
    const discard = vi.fn(() => Promise.resolve());
    const clear = vi.fn();
    const opening = new SessionOpening(
      { create, discard } as unknown as DeviceKeys,
      { clear } as unknown as SignOutMark,
    );
    return { opening, commit, create, clear };
  }

  const signedIn = () => Promise.resolve({ accessToken: 'token' });

  it('stores the pair and clears the sign-out mark once a token arrives', async () => {
    const { opening, commit, clear } = setup();
    const request = vi.fn(signedIn);

    await opening.open(request);

    expect(request).toHaveBeenCalledWith({ [DEVICE_KEY_HEADER]: 'key-1' });
    expect(commit).toHaveBeenCalledTimes(1);
    expect(clear).toHaveBeenCalledTimes(1);
  });

  it('keeps the pair for a retry after a refusal', async () => {
    const { opening, commit, create, clear } = setup();
    const refusal: ApiProblem = problemFrom(401, null, null);

    await expect(opening.open(() => Promise.reject(refusal))).rejects.toBe(refusal);
    expect(commit).not.toHaveBeenCalled();
    expect(clear).not.toHaveBeenCalled();
    await opening.open(signedIn);

    expect(create).toHaveBeenCalledTimes(1);
  });

  it('takes a new pair after an attempt with no answer', async () => {
    const { opening, create } = setup();

    await expect(opening.open(() => Promise.reject(networkProblem()))).rejects.toBeDefined();
    await opening.open(signedIn);

    expect(create).toHaveBeenCalledTimes(2);
  });
});
