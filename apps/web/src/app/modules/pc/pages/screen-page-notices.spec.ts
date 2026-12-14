import { signal } from '@angular/core';
import type { DirectOfferRefusal, DirectOpenCause } from '../../../core/direct/direct-channel';
import type { ScreenFailureCause } from '../data/screen-failure';
import type { ScreenPhase } from '../data/screen-connection-state';
import type { ScreenViewState } from '../data/screen-viewer';
import { ScreenPageNotices } from './screen-page-notices';

function notices(
  cause: DirectOpenCause | null,
  phase: ScreenPhase = 'idle',
  state: ScreenViewState = 'ok',
  autoResume = false,
): ScreenPageNotices {
  return new ScreenPageNotices({
    phase: signal<ScreenPhase>(phase),
    state: signal<ScreenViewState>(state),
    failure: signal<ScreenFailureCause | null>(null),
    directBlock: signal<DirectOfferRefusal | null>(null),
    canOpen: signal(false),
    openFailure: signal<DirectOpenCause | null>(cause),
    autoResume: signal(autoResume),
  });
}

const idleNotice = (cause: DirectOpenCause | null) => notices(cause).idleNotice();

describe('ScreenPageNotices', () => {
  it.each<DirectOpenCause>(['open-timeout', 'connection-failed'])(
    'shows no away-from-home notice when the phone never reached the PC (%s)',
    (cause) => {
      expect(idleNotice(cause)).toBeNull();
    },
  );

  it('shows no waiting text while the direct channel is still opening', () => {
    expect(idleNotice(null)).toBeNull();
  });

  it.each<[ScreenPhase, ScreenViewState, boolean]>([
    ['locked', 'ok', false],
    ['live', 'locked', false],
    ['connecting', 'ok', true],
  ])('shows no locked-PC notice (phase %s, state %s, reopening %s)', (phase, state, resume) => {
    expect(notices(null, phase, state, resume).notice()).toBeNull();
  });

  it.each<DirectOpenCause>(['start-timeout', 'offer-network', 'offer-session', 'setup'])(
    'keeps the network hint out of failures that are not about the route (%s)',
    (cause) => {
      const text = idleNotice(cause);
      expect(text).toContain('Não foi possível abrir o canal direto com o PC.');
      expect(text).not.toContain('mesma rede');
    },
  );
});
