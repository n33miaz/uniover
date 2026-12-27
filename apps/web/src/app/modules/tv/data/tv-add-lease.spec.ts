import { signal } from '@angular/core';
import type { PromptLeaseHandle, TvPromptLease } from '../../../core/tv-permission/tv-prompt-lease';
import { StepTimeout } from './tv-add-flow-switch';
import { TvAddLease } from './tv-add-lease';

describe('tv add lease', () => {
  function handle(lost = false) {
    return { lost: signal(lost), release: vi.fn() } satisfies PromptLeaseHandle;
  }

  function setup(answer: () => Promise<PromptLeaseHandle>) {
    const onLost: (() => void)[] = [];
    const hold = vi.fn((_tvId: string | undefined, callback?: () => void) => {
      if (callback) onLost.push(callback);
      return answer();
    });
    const lost = vi.fn();
    const lease = new TvAddLease(
      { hold } as unknown as TvPromptLease,
      () => Promise.resolve(),
      lost,
    );
    return { lease, hold, lost, onLost };
  }

  it('holds the lease of the TV until it is dropped', async () => {
    const made = handle();
    const { lease, hold } = setup(() => Promise.resolve(made));

    await expect(lease.open('tv-1', 1000, () => true)).resolves.toBe(made);
    expect(hold).toHaveBeenCalledWith('tv-1', expect.any(Function));
    expect(lease.held).toBe(made);

    lease.drop();
    expect(made.release).toHaveBeenCalledTimes(1);
    expect(lease.held).toBeNull();
  });

  it('asks for nothing when the step was left before the screen painted', async () => {
    const { lease, hold } = setup(() => Promise.resolve(handle()));

    await expect(lease.open('tv-1', 1000, () => false)).resolves.toBeNull();
    expect(hold).not.toHaveBeenCalled();
  });

  it('releases a lease that opens after the step was left', async () => {
    const made = handle();
    let current = true;
    const { lease } = setup(() => {
      current = false;
      return Promise.resolve(made);
    });

    await expect(lease.open('tv-1', 1000, () => current)).resolves.toBeNull();
    expect(made.release).toHaveBeenCalledTimes(1);
    expect(lease.held).toBeNull();
  });

  it('releases a lease that opens after the deadline', async () => {
    const made = handle();
    let arrive: (value: PromptLeaseHandle) => void = () => undefined;
    const { lease } = setup(() => new Promise((resolve) => (arrive = resolve)));

    await expect(lease.open('tv-1', 5, () => true)).rejects.toBeInstanceOf(StepTimeout);
    arrive(made);
    await vi.waitFor(() => expect(made.release).toHaveBeenCalledTimes(1));
    expect(lease.held).toBeNull();
  });

  it('answers null for a lease that is born lost', async () => {
    const { lease } = setup(() => Promise.resolve(handle(true)));

    await expect(lease.open('tv-1', 1000, () => true)).resolves.toBeNull();
  });

  it('reports only the loss of the lease in use', async () => {
    const { lease, lost, onLost } = setup(() => Promise.resolve(handle()));
    await lease.open('tv-1', 1000, () => true);
    await lease.open('tv-1', 1000, () => true);

    onLost[0]();
    expect(lost).not.toHaveBeenCalled();
    onLost[1]();
    expect(lost).toHaveBeenCalledTimes(1);
  });
});
