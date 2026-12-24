import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { AdbPermission, TvState } from '../data/tv-types';
import { TvAdbPermission } from '../data/tv-adb-permission';
import { TvStore } from '../data/tv-store';
import { FakeTvStore, HOT, createFakeTvStore } from '../tv-test-kit';
import { AdbPermissionNotice } from './adb-permission';

const PC_OFF: TvState = { ...HOT, agentOnline: false };

/** What the phone knows is a double here; how it is asked is in `tv-adb-permission-phone.spec.ts`. */
describe('AdbPermissionNotice with a TV the phone carries', () => {
  const phone = signal<AdbPermission | null>(null);
  const permission = {
    phone,
    phoneLists: signal(false),
    needs: signal(false),
    sheetOpen: signal(false),
    phase: signal('intro'),
    waiting: signal(false),
    done: signal(false),
    cleared: signal(false),
    canRebind: signal(true),
    heldByPhone: vi.fn(),
    observe: vi.fn(),
    offer: vi.fn(),
    attach: vi.fn(),
    detach: vi.fn(),
    modalClosed: vi.fn(),
  };
  let store: FakeTvStore;

  const mount = (state: TvState) => {
    store = createFakeTvStore();
    store.state.set(state);
    TestBed.configureTestingModule({
      providers: [
        { provide: TvStore, useValue: store },
        { provide: TvAdbPermission, useValue: permission },
      ],
    });
    TestBed.createComponent(AdbPermissionNotice).detectChanges();
  };

  beforeEach(() => {
    phone.set(null);
    permission.phoneLists.set(false);
    permission.needs.set(false);
    permission.sheetOpen.set(false);
    permission.heldByPhone.mockReset().mockReturnValue(false);
    permission.observe.mockReset();
    permission.offer.mockReset();
  });

  it('tells what the phone knows while the PC is off, and offers the request', () => {
    phone.set('missing');
    mount(PC_OFF);
    expect(permission.observe).toHaveBeenCalledExactlyOnceWith('missing', null);
    expect(permission.offer).toHaveBeenCalledTimes(1);
  });

  it('keeps following the PC when it is on, and still offers the request of the phone', () => {
    phone.set('missing');
    mount({ ...HOT, adbPermission: 'pending' });
    expect(permission.observe).toHaveBeenCalledExactlyOnceWith('pending', null);
    expect(permission.offer).toHaveBeenCalledTimes(1);
  });

  it('does not close the open request of the phone because the TV accepted the PC', () => {
    phone.set('missing');
    permission.sheetOpen.set(true);
    mount({ ...HOT, adbPermission: 'granted' });
    expect(permission.observe).not.toHaveBeenCalled();
  });

  it('leaves the state to the phone while it asks', () => {
    phone.set('pending');
    permission.heldByPhone.mockReturnValue(true);
    mount(PC_OFF);
    expect(permission.heldByPhone).toHaveBeenCalledWith('pending');
    expect(permission.observe).not.toHaveBeenCalled();
    expect(permission.offer).not.toHaveBeenCalled();
  });

  it('offers nothing once the TV accepted the phone', () => {
    phone.set('granted');
    mount(PC_OFF);
    expect(permission.observe).toHaveBeenCalledExactlyOnceWith('granted', null);
    expect(permission.offer).not.toHaveBeenCalled();
  });

  it('reads the apps of a TV only of this phone when it can, and again only after a change', () => {
    mount(PC_OFF);
    expect(store.refreshShortcuts).not.toHaveBeenCalled();
    permission.phoneLists.set(true);
    TestBed.tick();
    expect(store.refreshShortcuts).toHaveBeenCalledExactlyOnceWith({
      quiet: true,
      quietIntervalMs: 0,
    });
  });
});
