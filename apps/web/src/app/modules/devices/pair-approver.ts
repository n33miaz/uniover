import { type Signal, computed } from '@angular/core';
import type { SessionState } from '../../core/session/session-state';

/**
 * Quem pode aprovar um computador com a conta aberta: toda conta (o administrador pela rota dele, as demais pela do
 * próprio computador). Nenhuma depende de liberação do administrador; o que nasce do pareamento é só de quem aprovou.
 */
export interface PairApprover {
  readonly approver: Signal<'owner' | 'guest' | null>;
}

export function pairApprover(session: SessionState): PairApprover {
  const approver = computed(() => {
    if (session.status() !== 'authenticated' && session.status() !== 'pending') return null;
    return session.isGuest() ? 'guest' : 'owner';
  });
  return { approver };
}
