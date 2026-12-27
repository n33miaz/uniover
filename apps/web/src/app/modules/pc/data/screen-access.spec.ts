import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { PcAvailability } from '../../../core/modules/pc-availability';
import { SessionState } from '../../../core/session/session-state';
import { PcSharing } from './pc-sharing';
import { PcScreenAccess } from './screen-access';

function setup(opts: {
  /** The PC in use is somebody else's, with only these scopes. */
  sharedWith?: string[];
  capabilities?: string[];
  role?: 'owner' | 'guest';
  permissions?: string[];
}) {
  const user = signal({ role: opts.role ?? 'owner', permissions: opts.permissions });
  TestBed.configureTestingModule({
    providers: [
      {
        provide: PcSharing,
        useValue: { can: (scope: string) => opts.sharedWith?.includes(scope) ?? true },
      },
      { provide: PcAvailability, useValue: { capabilities: () => opts.capabilities ?? [] } },
      {
        provide: SessionState,
        useValue: { isAuthenticated: () => true, role: () => user().role, user },
      },
    ],
  });
  return TestBed.inject(PcScreenAccess);
}

describe('PcScreenAccess', () => {
  it('is hidden while the PC does not declare the screen capability (flag off)', () => {
    expect(setup({ capabilities: ['pc.key.v2'] }).allowed()).toBe(false);
  });

  it('is allowed for the owner when the PC declares the capability', () => {
    expect(setup({ capabilities: ['pc.screen.v1'] }).allowed()).toBe(true);
  });

  it('takes the blocks that changed only from a PC that declares them, with its screen allowed', () => {
    const blocks = ['pc.screen.v1', 'pc.screen.blocks.v1'];
    expect(setup({ capabilities: ['pc.screen.v1'] }).blocks()).toBe(false);
    TestBed.resetTestingModule();
    expect(setup({ capabilities: blocks }).blocks()).toBe(true);
    TestBed.resetTestingModule();
    expect(setup({ capabilities: blocks, sharedWith: ['control'] }).blocks()).toBe(false);
  });

  it('is hidden on the PC of somebody who did not share its screen', () => {
    const capabilities = ['pc.screen.v1', 'pc.abs.v1'];
    const access = setup({ capabilities, sharedWith: ['control', 'power'] });
    expect([access.allowed(), access.touch()]).toEqual([false, false]);
    TestBed.resetTestingModule();
    expect(setup({ capabilities, sharedWith: ['control', 'screen'] }).allowed()).toBe(true);
  });

  it('is allowed for a guest with the pc:screen permission when the PC declares the capability', () => {
    expect(
      setup({
        capabilities: ['pc.screen.v1'],
        role: 'guest',
        permissions: ['module:pc', 'pc:screen'],
      }).allowed(),
    ).toBe(true);
  });

  it('is hidden for a guest without the pc:screen permission, even with the PC control', () => {
    const access = setup({
      capabilities: ['pc.screen.v1'],
      role: 'guest',
      permissions: ['module:pc'],
    });
    expect(access.accountCanView()).toBe(false);
    expect(access.allowed()).toBe(false);
  });

  it('is hidden for a guest whose permission list has not loaded yet', () => {
    expect(setup({ capabilities: ['pc.screen.v1'], role: 'guest' }).allowed()).toBe(false);
  });

  it('is hidden for a guest with the permission while the PC does not declare the capability', () => {
    expect(
      setup({
        capabilities: ['pc.key.v2'],
        role: 'guest',
        permissions: ['module:pc', 'pc:screen'],
      }).allowed(),
    ).toBe(false);
  });

  it('only offers the touch when the PC also declares pc.abs.v1', () => {
    expect(setup({ capabilities: ['pc.screen.v1'] }).touch()).toBe(false);
    TestBed.resetTestingModule();
    expect(setup({ capabilities: ['pc.screen.v1', 'pc.abs.v1'] }).touch()).toBe(true);
  });

  it('never offers the touch without the screen itself', () => {
    expect(setup({ capabilities: ['pc.abs.v1'] }).touch()).toBe(false);
  });
});
