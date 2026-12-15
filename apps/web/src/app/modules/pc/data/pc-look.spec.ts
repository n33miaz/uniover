import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { PcAvailability, type PcStatus } from '../../../core/modules/pc-availability';
import { SessionState } from '../../../core/session/session-state';
import { PC_BOOT_SWITCH_KEY, PcLook } from './pc-look';
import { PcScreenAccess } from './screen-access';

const READY: PcStatus = {
  available: true,
  online: true,
  apps: [],
  capabilities: [],
  volume: null,
  name: 'Notebook',
};

describe('PcLook', () => {
  function visit(account: string, first: PcStatus | null, screen = false) {
    TestBed.resetTestingModule();
    const status = signal<PcStatus | null>(first);
    TestBed.configureTestingModule({
      providers: [
        { provide: PcAvailability, useValue: { status } },
        { provide: SessionState, useValue: { accountId: signal(account) } },
        {
          provide: PcScreenAccess,
          useValue: { accountCanView: signal(true), allowed: signal(screen) },
        },
      ],
    });
    const look = TestBed.inject(PcLook);
    TestBed.tick();
    return { look, status };
  }

  beforeEach(() => localStorage.clear());

  it('knows nothing on the first visit: no name, and the room of the switch is kept', () => {
    const { look } = visit('ana', null);
    expect(look.name()).toBeNull();
    expect(look.expectsSwitch()).toBe(true);
  });

  it('remembers the name and the missing switch for the first frame of the next visit', () => {
    visit('ana', READY);
    const { look } = visit('ana', null);
    expect(look.name()).toBe('Notebook');
    expect(look.expectsSwitch()).toBe(false);
    expect(localStorage.getItem(PC_BOOT_SWITCH_KEY)).toBe('0');
  });

  it('never shows one account the PC of another', () => {
    visit('ana', READY);
    expect(visit('bia', null).look.name()).toBeNull();
  });

  it('keeps what it knew while the PC is off, and a new answer wins over it', () => {
    visit('ana', READY, true);
    visit('ana', { ...READY, online: false, name: 'Notebook' });
    const { look, status } = visit('ana', null);
    expect(look.expectsSwitch()).toBe(true);
    status.set({ ...READY, name: 'Sala' });
    expect(look.name()).toBe('Sala');
  });
});
