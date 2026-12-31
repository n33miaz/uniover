import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { PcChoice } from '../../../core/direct/pc-choice';
import { PcApi } from './pc-api';
import { UP_RETRY_BACKOFF_MS } from './pc-store-held-keys';
import { PcStoreLeftRelease, type PcStoreLeftReleaseHost } from './pc-store-left-release';
import { signIn } from './pc-store-test-kit';

const LEFT_DESK = { keepalive: true, pc: 'pc-desk' };
const ALL_WAITS = UP_RETRY_BACKOFF_MS.reduce((sum, ms) => sum + ms, 0);
const offline = () => Promise.reject(new HttpErrorResponse({ status: 503 }));

/** The left button held on the desk, with the choice and the session real and the API faked. */
function setup(overrides: Partial<PcStoreLeftReleaseHost> = {}) {
  const api = {
    click: vi.fn<(...args: unknown[]) => Promise<void>>(() => Promise.resolve()),
    keyRelease: vi.fn<(...args: unknown[]) => Promise<void>>(() => Promise.resolve()),
  };
  TestBed.configureTestingModule({ providers: [{ provide: PcApi, useValue: api }] });
  signIn('person');
  const choice = TestBed.inject(PcChoice);
  choice.choose({ id: 'pc-desk', name: 'Desk' });
  const account = choice.scope();
  const release = TestBed.runInInjectionContext(
    () =>
      new PcStoreLeftRelease({
        account: () => account,
        inUse: () => 'pc-desk',
        heldKeys: () => [],
        inputTail: () => Promise.resolve(),
        drag: () => ({ mayBeHeld: true, tail: Promise.resolve() }),
        ...overrides,
      }),
  );
  const leaveDesk = () => choice.choose({ id: 'pc-notebook', name: 'Notebook' });
  return { api, release, leaveDesk };
}

describe('PcStoreLeftRelease', () => {
  afterEach(() => {
    vi.useRealTimers();
    localStorage.clear();
  });

  it.each([
    ['no PC is in use', { inUse: () => null }],
    ['the state belongs to another scope', { account: () => 'another-scope' }],
  ])('sends nothing when %s, even with the button held', (_case, overrides) => {
    const { api, release } = setup(overrides);

    expect(release.releaseHeld()).toBeUndefined();
    expect(api.click).not.toHaveBeenCalled();
  });

  it('stops retrying the left UP once one gets through', async () => {
    vi.useFakeTimers();
    const { api, release } = setup();
    api.click.mockImplementationOnce(offline);

    const releasing = release.releaseHeld();
    await vi.advanceTimersByTimeAsync(ALL_WAITS);
    await releasing;

    expect(api.click.mock.calls).toEqual([
      ['LEFT', 'UP', LEFT_DESK],
      ['LEFT', 'UP', LEFT_DESK],
    ]);
  });

  it('gives up after the last retry without rejecting', async () => {
    vi.useFakeTimers();
    const { api, release } = setup();
    api.click.mockImplementation(offline);

    const releasing = release.releaseHeld();
    await vi.advanceTimersByTimeAsync(ALL_WAITS);

    await expect(releasing).resolves.toEqual([undefined]);
    expect(api.click).toHaveBeenCalledTimes(1 + UP_RETRY_BACKOFF_MS.length);
  });

  it('releases a late press on the PC that was left, and only after it was left', async () => {
    const { release, leaveDesk } = setup();
    const up = vi.fn<(pc: string) => Promise<void>>(() => Promise.resolve());
    const late = release.lateRelease(up);

    late();
    expect(up).not.toHaveBeenCalled();

    leaveDesk();
    late();
    expect(up).toHaveBeenCalledExactlyOnceWith('pc-desk');
  });

  it('drops a late press once another person signed in', () => {
    const { release, leaveDesk } = setup();
    const up = vi.fn<(pc: string) => Promise<void>>(() => Promise.resolve());
    const late = release.lateRelease(up);
    leaveDesk();

    signIn('another');
    late();

    expect(up).not.toHaveBeenCalled();
  });
});
