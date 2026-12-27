import { PcScreenProbeLease } from './screen-probe-lease';

// Taking and releasing the lease is covered by the probe and screen page specs.
describe('PcScreenProbeLease', () => {
  it('is released by one end, however many times it was taken', () => {
    const lease = new PcScreenProbeLease();
    lease.begin();
    lease.begin();

    lease.end();

    expect(lease.probing()).toBe(false);
  });

  it('stays free when ended without being taken, and can be taken after', () => {
    const lease = new PcScreenProbeLease();

    lease.end();
    expect(lease.probing()).toBe(false);

    lease.begin();
    expect(lease.probing()).toBe(true);
  });
});
