import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { Router } from '@angular/router';
import type { PcSharing } from './data/pc-sharing';
import type { PcStore } from './data/pc-store';
import type { PcScreenAccess } from './data/screen-access';
import { guardPcPage } from './pc-page-guards';

function setup(initial: {
  path?: string;
  onScreen?: boolean;
  allowed?: boolean;
  remote?: boolean;
  phase?: 'ready' | 'offline';
  inUse?: object | null;
  canPower?: boolean;
  ended?: { what: 'pc' | 'screen'; name: string } | null;
  notice?: { kind: string } | null;
} = {}) {
  const currentPath = signal(initial.path ?? '/pc');
  const onScreen = signal(initial.onScreen ?? false);
  const allowed = signal(initial.allowed ?? true);
  const remote = signal(initial.remote ?? false);
  const phase = signal<'ready' | 'offline'>(initial.phase ?? 'offline');
  const inUse = signal<object | null>(initial.inUse ?? null);
  const canPower = signal(initial.canPower ?? true);
  const ended = signal(initial.ended ?? null);
  const notice = signal<{ kind: string } | null>(initial.notice ?? null);
  const powerOpen = signal(true);
  const screenEnded = vi.fn();
  const release = vi.fn(() => Promise.resolve(null));
  const refresh = vi.fn(() => Promise.resolve(true));
  const navigateByUrl = vi.fn(() => Promise.resolve(true));
  const store = { phase, notice, release, refresh } as unknown as PcStore;
  const sharing = {
    inUse,
    ended,
    can: vi.fn(() => canPower()),
    screenEnded,
  } as unknown as PcSharing;
  const access = { allowed } as unknown as PcScreenAccess;
  const router = { navigateByUrl } as unknown as Router;

  TestBed.runInInjectionContext(() =>
    guardPcPage({ store, sharing, access, router, path: currentPath, onScreen, remote, powerOpen }),
  );
  TestBed.tick();

  return {
    currentPath,
    onScreen,
    allowed,
    remote,
    phase,
    inUse,
    canPower,
    ended,
    notice,
    powerOpen,
    screenEnded,
    release,
    refresh,
    navigateByUrl,
  };
}

describe('guardPcPage', () => {
  it('ends the screen and returns to the PC when screen access is lost while ready', () => {
    const state = setup({ onScreen: true, phase: 'ready' });
    state.allowed.set(false);
    TestBed.tick();

    expect(state.screenEnded).toHaveBeenCalledOnce();
    expect(state.navigateByUrl).toHaveBeenCalledWith('/pc');
  });

  it('returns to the PC when shared PC access ends on another path', () => {
    const state = setup({ path: '/pc/arquivos', ended: { what: 'pc', name: 'Desk' } });

    expect(state.navigateByUrl).toHaveBeenCalledWith('/pc');
  });

  it('does not navigate when shared PC access ends on the PC page', () => {
    const state = setup({ ended: { what: 'pc', name: 'Desk' } });

    expect(state.navigateByUrl).not.toHaveBeenCalled();
  });

  it('closes the power window and redirects the power page when power is not shared', () => {
    const state = setup({ path: '/pc/energia', inUse: {}, canPower: false });

    expect(state.powerOpen()).toBe(false);
    expect(state.navigateByUrl).toHaveBeenCalledWith('/pc', { replaceUrl: true });
  });

  it('redirects shared files to the owner PC page', () => {
    const state = setup({ path: '/pc/arquivos', inUse: {}, canPower: true });

    expect(state.navigateByUrl).toHaveBeenCalledWith('/pc');
  });

  it('releases held controls unless a ready remote PC is active', () => {
    const state = setup({ phase: 'ready' });
    expect(state.release).toHaveBeenCalledWith({ persistent: true });

    const remote = setup({ phase: 'ready', remote: true });
    expect(remote.release).not.toHaveBeenCalled();

    remote.remote.set(false);
    TestBed.tick();
    expect(remote.release).toHaveBeenCalledWith({ persistent: true });
  });

  it.each(['forbidden', 'not-found', 'unavailable'])('refreshes a shared PC after a %s notice', (kind) => {
    const state = setup({ inUse: {}, notice: { kind } });

    expect(state.refresh).toHaveBeenCalledOnce();
  });

  it('does not refresh a notice when a PC is not shared', () => {
    const state = setup({ notice: { kind: 'forbidden' } });

    expect(state.refresh).not.toHaveBeenCalled();
  });
});
