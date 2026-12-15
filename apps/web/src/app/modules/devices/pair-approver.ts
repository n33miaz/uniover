import { type Signal, computed } from '@angular/core';
import { canUseModule } from '../../core/auth/guest-home';
import type { SessionState } from '../../core/session/session-state';

/** Quem pode aprovar um computador com a conta aberta: o administrador ou o convidado com a TV ou o controle do PC. */
export interface PairApprover {
  readonly approver: Signal<'owner' | 'guest' | null>;
  /** Só o convidado com a TV ganha a "TV própria" ao aprovar; com só o controle do PC, o computador entra sem TV. */
  readonly guestHasTv: Signal<boolean>;
}

export function pairApprover(session: SessionState): PairApprover {
  const can = (module: 'tv' | 'pc') =>
    canUseModule(session.role(), session.knownPermissions(), module);
  const guestHasTv = computed(() => can('tv'));
  const approver = computed(() => {
    if (session.status() !== 'authenticated' && session.status() !== 'pending') return null;
    if (!session.isGuest()) return 'owner';
    return guestHasTv() || can('pc') ? 'guest' : null;
  });
  return { approver, guestHasTv };
}
