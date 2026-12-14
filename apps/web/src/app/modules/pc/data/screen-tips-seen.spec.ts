import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { AccountScope } from '../../../core/session/account-scope';
import { screenTipsSeenKey } from './screen-tips';
import { PcScreenTipsSeen } from './screen-tips-seen';

function setup() {
  const account = signal<string | null>('account-1');
  TestBed.configureTestingModule({
    providers: [{ provide: AccountScope, useValue: { id: account } }],
  });
  return { seen: TestBed.inject(PcScreenTipsSeen), account };
}

/** What the browser fires in this tab when another tab of the same site writes to localStorage. */
function storageFromAnotherTab(key: string | null): void {
  window.dispatchEvent(new StorageEvent('storage', { key }));
}

describe('PcScreenTipsSeen', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => {
    TestBed.resetTestingModule();
    localStorage.clear();
  });

  it('marks the guide as seen for the account in use', () => {
    const { seen } = setup();
    expect(seen.fresh()).toBe(true);
    seen.markSeen();
    expect(seen.fresh()).toBe(false);
    expect(localStorage.getItem(screenTipsSeenKey('account-1'))).not.toBeNull();
  });

  it('drops the dot when another tab marks the guide for this account', () => {
    const { seen } = setup();
    expect(seen.fresh()).toBe(true);
    localStorage.setItem(screenTipsSeenKey('account-1'), '1');
    storageFromAnotherTab(screenTipsSeenKey('account-1'));
    expect(seen.fresh()).toBe(false);
  });

  it('brings the dot back when another tab clears the storage', () => {
    localStorage.setItem(screenTipsSeenKey('account-1'), '1');
    const { seen } = setup();
    expect(seen.fresh()).toBe(false);
    localStorage.clear();
    storageFromAnotherTab(null);
    expect(seen.fresh()).toBe(true);
  });

  it('keeps the dot when another tab marks the guide for a different account', () => {
    const { seen } = setup();
    expect(seen.fresh()).toBe(true);
    localStorage.setItem(screenTipsSeenKey('account-2'), '1');
    storageFromAnotherTab(screenTipsSeenKey('account-2'));
    expect(seen.fresh()).toBe(true);
  });
});
