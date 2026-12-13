import { signal } from '@angular/core';
import type { DirectOfferRefusal, DirectOpenCause } from '../../../core/direct/direct-channel';
import type { ScreenFailureCause } from '../data/screen-failure';
import type { ScreenPhase } from '../data/screen-connection-state';
import type { ScreenViewState } from '../data/screen-viewer';
import { ScreenPageNotices } from './screen-page-notices';

const SAME_NETWORK = 'A tela só abre com o celular na mesma rede do PC.';

function idleNotice(cause: DirectOpenCause): string | null {
  const notices = new ScreenPageNotices({
    phase: signal<ScreenPhase>('idle'),
    state: signal<ScreenViewState>('ok'),
    failure: signal<ScreenFailureCause | null>(null),
    directBlock: signal<DirectOfferRefusal | null>(null),
    canOpen: signal(false),
    openFailure: signal<DirectOpenCause | null>(cause),
    autoResume: signal(false),
  });
  return notices.idleNotice();
}

describe('ScreenPageNotices', () => {
  it.each<DirectOpenCause>(['open-timeout', 'connection-failed'])(
    'says the screen needs the same network when the phone never reached the PC (%s)',
    (cause) => {
      expect(idleNotice(cause)).toContain(SAME_NETWORK);
    },
  );

  it.each<DirectOpenCause>(['start-timeout', 'offer-network', 'offer-session', 'setup'])(
    'keeps the network hint out of failures that are not about the route (%s)',
    (cause) => {
      const text = idleNotice(cause);
      expect(text).toContain('Não foi possível abrir o canal direto com o PC.');
      expect(text).not.toContain(SAME_NETWORK);
    },
  );
});
