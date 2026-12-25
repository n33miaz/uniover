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
  it.each<[DirectOfferRefusal | null, PcFailureKind | null, DirectOfferRefusal | null]>([
    [null, null, null],
    ['device-pending', null, 'device-pending'],
    ['device-unknown', null, 'device-unknown'],
    ['device-denied', null, 'device-denied'],
    ['forbidden', 'device-pending', 'forbidden'],
    [null, 'device-pending', 'device-pending'],
    [null, 'device-unknown', 'device-unknown'],
    ['device-pending', 'device-denied', 'device-denied'],
  ])('offer %s and module notice %s block as %s', (offer, notice, block) => {
    const { sources, approval } = setup();
    sources.offerRefusal.set(offer);
    sources.storeNotice.set(notice === null ? null : failure(notice));

    expect(approval.directBlock()).toBe(block);
  });

  it('asks once while a request is under way and again after it ends', async () => {
    const { sources, pending, approval } = setup();
    const first = approval.retry();
    await approval.retry();
    expect(sources.requestApproval).toHaveBeenCalledTimes(1);

    pending[0]!.resolve();
    await first;

    void approval.retry();
    expect(sources.requestApproval).toHaveBeenCalledTimes(2);
  });

  it('can ask again and passes the error on when the request fails', async () => {
    const { sources, pending, approval } = setup();
    const request = approval.retry();
    pending[0]!.reject(new Error('failed'));

    await expect(request).rejects.toThrow('failed');
    void approval.retry();
    expect(sources.requestApproval).toHaveBeenCalledTimes(2);
  });

  it('keeps the new account request when the previous one ends after a reset', async () => {
    const { sources, pending, approval } = setup();
    const previous = approval.retry();
    sources.accountId.set('account-b');
    approval.reset();

    const current = approval.retry();
    pending[0]!.resolve();
    await previous;
    // Still the one of the new account: another tap asks nothing.
    await approval.retry();
    expect(sources.requestApproval).toHaveBeenCalledTimes(2);

    pending[1]!.resolve();
    await current;
    void approval.retry();
    expect(sources.requestApproval).toHaveBeenCalledTimes(3);
  });
});
