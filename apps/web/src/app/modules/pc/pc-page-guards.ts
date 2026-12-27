import { effect, untracked, type Signal, type WritableSignal } from '@angular/core';
import type { Router } from '@angular/router';
import type { PcSharing } from './data/pc-sharing';
import type { PcStore } from './data/pc-store';
import type { PcScreenAccess } from './data/screen-access';

/** The page that stays with the owner of a computer, whatever was shared. */
const FILES_PAGE = '/pc/arquivos';
/** The address that opens the power window. */
const POWER_PAGE = '/pc/energia';

/** What the shell reads, and the one window it closes, to leave what is no longer allowed. */
export interface PcPageGuards {
  store: PcStore;
  sharing: PcSharing;
  access: PcScreenAccess;
  router: Router;
  path: Signal<string>;
  onScreen: Signal<boolean>;
  remote: Signal<boolean>;
  powerOpen: WritableSignal<boolean>;
}

/**
 * The shell's way out when the PC, the access to it or the page changes: leaves the page, closes the power window or lets
 * go of what is held on the PC. Creates effects, so it is called in an injection context.
 */
export function guardPcPage(shell: PcPageGuards): void {
  const { store, sharing, access, router, path: currentPath, onScreen, remote, powerOpen } = shell;
  // The PC lost the screen (capability withdrawn or permission revoked) while it stays connected: back to the mouse,
  // as when the route is entered without access.
  effect(() => {
    if (onScreen() && store.phase() === 'ready' && !access.allowed()) {
      untracked(() => {
        sharing.screenEnded();
        void router.navigateByUrl('/pc');
      });
    }
  });
  // The access to somebody else's PC ended: back to the remote, whatever was open.
  effect(() => {
    if (sharing.ended()?.what !== 'pc') return;
    untracked(() => {
      if (currentPath() !== '/pc') void router.navigateByUrl('/pc');
    });
  });
  // Nor does a page stay open for what was not shared.
  effect(() => {
    if (sharing.inUse() === null) return;
    const path = currentPath();
    const power = sharing.can('power');
    untracked(() => {
      if (!power) powerOpen.set(false);
      if (!power && path === POWER_PAGE) {
        void router.navigateByUrl('/pc', { replaceUrl: true });
      } else if (path === FILES_PAGE) void router.navigateByUrl('/pc');
    });
  });
  // Between the two tabs a button held on the PC stays held (the shortcuts of both let go of it); any other page lets go.
  effect(() => {
    if (remote() && store.phase() === 'ready') return;
    untracked(() => void store.release({ persistent: true }));
  });
  // A refusal on somebody else's PC may be its owner changing the access: the state is read again now, not at the next poll.
  effect(() => {
    const kind = store.notice()?.kind;
    if (kind !== 'forbidden' && kind !== 'not-found' && kind !== 'unavailable') return;
    untracked(() => {
      if (sharing.inUse() !== null) void store.refresh();
    });
  });
}
