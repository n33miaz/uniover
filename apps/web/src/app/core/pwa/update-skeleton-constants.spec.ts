import {
  BOOT_LEAVE_MS,
  BOOT_SKELETON_ID,
  PAGE_READY_TIMEOUT_MS,
  ROUTE_WAIT_MS,
  SLOW_BOOT_MS,
} from './update-skeleton-constants';

describe('update skeleton constants', () => {
  it('exports the expected values', () => {
    expect(SLOW_BOOT_MS).toBe(300);
    expect(ROUTE_WAIT_MS).toBe(200);
    expect(BOOT_SKELETON_ID).toBe('boot-skeleton');
    expect(BOOT_LEAVE_MS).toBe(260);
    expect(PAGE_READY_TIMEOUT_MS).toBe(8_000);
  });

  it('keeps the timing values in order', () => {
    expect(ROUTE_WAIT_MS).toBeLessThan(SLOW_BOOT_MS);
    expect(SLOW_BOOT_MS).toBeLessThan(PAGE_READY_TIMEOUT_MS);
    expect(BOOT_LEAVE_MS).toBeGreaterThan(0);
  });
});
