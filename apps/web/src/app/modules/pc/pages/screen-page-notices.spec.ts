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

  it('says nothing while the screen opens: the loading area already says it', () => {
    expect(notices(null, 'connecting').notice()).toBeNull();
  });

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

  it.each<[ScreenPhase, DirectOfferRefusal, string]>([
    ['locked', 'device-pending', 'Para ver a tela, aprove este aparelho no PC.'],
    ['locked', 'device-unknown', 'O PC ainda não reconheceu este aparelho. Tente novamente.'],
    ['stopped', 'device-pending', 'Para ver a tela, aprove este aparelho no PC.'],
    ['failed', 'device-pending', 'Para ver a tela, aprove este aparelho no PC.'],
  ])('asks for the approval the reopening needs (phase %s, %s)', (phase, block, text) => {
    const page = new ScreenPageNotices({
      phase: signal<ScreenPhase>(phase),
      state: signal<ScreenViewState>('ok'),
      failure: signal<ScreenFailureCause | null>(null),
      directBlock: signal<DirectOfferRefusal | null>(block),
      canOpen: signal(false),
      openFailure: signal<DirectOpenCause | null>(null),
      autoResume: signal(false),
    });
    expect(page.notice()).toBe(text);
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
