import { signal } from '@angular/core';
import type { DirectOfferRefusal } from '../../../core/direct/direct-channel';
import type { PcFailure, PcFailureKind } from '../data/pc-failure';
import { ScreenPageApproval } from './screen-page-approval';

function setup() {
  const pending: { resolve: () => void; reject: (error: Error) => void }[] = [];
  const sources = {
    storeNotice: signal<PcFailure | null>(null),
    offerRefusal: signal<DirectOfferRefusal | null>(null),
    accountId: signal<string | null>('account-a'),
    requestApproval: vi.fn(
      () => new Promise<void>((resolve, reject) => pending.push({ resolve, reject })),
    ),
  };
  return { sources, pending, approval: new ScreenPageApproval(sources) };
}

const failure = (kind: PcFailureKind): PcFailure => ({ kind, message: 'text' });

describe('ScreenPageApproval', () => {
  it.each<[DirectOfferRefusal | null, PcFailureKind | null, DirectOfferRefusal | null, boolean]>([
    [null, null, null, false],
    ['device-pending', null, 'device-pending', true],
    ['device-unknown', null, 'device-unknown', true],
    ['device-denied', null, 'device-denied', false],
    ['forbidden', 'device-pending', 'forbidden', false],
    [null, 'device-pending', 'device-pending', false],
    [null, 'device-unknown', 'device-unknown', false],
    ['device-pending', 'device-denied', 'device-denied', false],
  ])('offer %s and module notice %s block as %s, retry %s', (offer, notice, block, retry) => {
    const { sources, approval } = setup();
    sources.offerRefusal.set(offer);
    sources.storeNotice.set(notice === null ? null : failure(notice));

    expect(approval.directBlock()).toBe(block);
    expect(approval.showRetry()).toBe(retry);
  });

  it('asks once while a request is under way and again after it ends', async () => {
    const { sources, pending, approval } = setup();
    const first = approval.retry();
    await approval.retry();
    expect(approval.retrying()).toBe(true);
    expect(sources.requestApproval).toHaveBeenCalledTimes(1);

    pending[0]!.resolve();
    await first;
    expect(approval.retrying()).toBe(false);

    void approval.retry();
    expect(sources.requestApproval).toHaveBeenCalledTimes(2);
  });

  it('frees the button and passes the error on when the request fails', async () => {
    const { pending, approval } = setup();
    const request = approval.retry();
    pending[0]!.reject(new Error('failed'));

    await expect(request).rejects.toThrow('failed');
    expect(approval.retrying()).toBe(false);
  });

  it('keeps the new account request when the previous one ends after a reset', async () => {
    const { sources, pending, approval } = setup();
    const previous = approval.retry();
    sources.accountId.set('account-b');
    approval.reset();
    expect(approval.retrying()).toBe(false);

    const current = approval.retry();
    pending[0]!.resolve();
    await previous;
    expect(approval.retrying()).toBe(true);

    pending[1]!.resolve();
    await current;
    expect(approval.retrying()).toBe(false);
  });
});
