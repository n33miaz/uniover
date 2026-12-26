import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { DirectOfferRefusal } from '../../../core/direct/direct-channel';
import type { ScreenFailureCause } from '../data/screen-failure';
import type { ScreenPhase } from '../data/screen-connection-state';
import type { ScreenViewState } from '../data/screen-viewer';
import { ScreenPageNotices, TOUCH_NOTICE_MS } from './screen-page-notices';

/** A page with no image and the direct channel away. */
function setup(phase: ScreenPhase) {
  const sources = {
    phase: signal<ScreenPhase>(phase),
    state: signal<ScreenViewState>('ok'),
    failure: signal<ScreenFailureCause | null>(null),
    directBlock: signal<DirectOfferRefusal | null>(null),
    canOpen: signal(false),
    hasFrame: signal(false),
    touch: signal<string | null>(null),
    toldElsewhere: signal(false),
  };
  return { sources, notices: new ScreenPageNotices(sources) };
}

describe('ScreenPageNotices', () => {
  it.each<ScreenPhase>(['idle', 'connecting', 'live', 'paused', 'locked', 'stopped', 'failed'])(
    'writes nothing because the image did not open (%s)',
    (phase) => {
      const { sources, notices } = setup(phase);
      for (const cause of [null, 'start-timeout', 'direct-lost', 'offer-network'] as const) {
        sources.failure.set(cause);
        expect(notices.notice()).toBeNull();
      }
    },
  );

  it.each<[ScreenPhase, DirectOfferRefusal, string]>([
    ['idle', 'device-pending', 'Para ver a tela, aprove este aparelho no PC.'],
    ['idle', 'device-denied', 'O PC não permitiu este aparelho a ver a tela.'],
    ['idle', 'forbidden', 'O servidor não liberou a visualização da tela'],
    ['connecting', 'device-pending', 'Para ver a tela, aprove este aparelho no PC.'],
    [
      'locked',
      'device-unknown',
      'O PC ainda não reconheceu este aparelho. Toque na tela para tentar de novo.',
    ],
    ['stopped', 'device-pending', 'Para ver a tela, aprove este aparelho no PC.'],
    ['failed', 'device-pending', 'Para ver a tela, aprove este aparelho no PC.'],
  ])('says what the channel waits for (phase %s, %s)', (phase, block, text) => {
    const { sources, notices } = setup(phase);
    sources.directBlock.set(block);
    expect(notices.refusal()).toContain(text);
    expect(notices.notice()).toBe(notices.refusal());
    // The image, or the channel, came: there is nothing to act on any more.
    sources.hasFrame.set(true);
    expect(notices.notice()).toBeNull();
    sources.hasFrame.set(false);
    sources.canOpen.set(true);
    expect(notices.notice()).toBeNull();
  });

  it.each<[ScreenFailureCause, string]>([
    ['device-pending', 'Para ver a tela, aprove este aparelho no PC.'],
    ['device-denied', 'O PC não permitiu este aparelho a ver a tela.'],
    ['forbidden', 'O servidor não liberou a visualização da tela'],
    ['offer-forbidden', 'O servidor não liberou a visualização da tela'],
  ])('says why the screen itself was refused (%s)', (cause, text) => {
    const { sources, notices } = setup('failed');
    sources.canOpen.set(true);
    sources.failure.set(cause);
    expect(notices.notice()).toContain(text);
  });

  it('explains an administrator window only over an image', () => {
    const { sources, notices } = setup('live');
    sources.canOpen.set(true);
    sources.state.set('elevated');
    expect(notices.notice()).toBeNull();
    sources.hasFrame.set(true);
    expect(notices.notice()).toContain('administrador');
  });

  it('writes one line at a time, the answer to the last touch first', () => {
    const { sources, notices } = setup('live');
    sources.canOpen.set(true);
    sources.hasFrame.set(true);
    sources.state.set('elevated');
    sources.touch.set('refused');
    expect(notices.shown()).toBe('refused');
    sources.touch.set(null);
    expect(notices.shown()).toBe(notices.notice());
  });

  it('leaves the word to the failure of the module while it is on show', () => {
    const { sources, notices } = setup('idle');
    sources.directBlock.set('device-pending');
    sources.toldElsewhere.set(true);
    expect(notices.shown()).toBeNull();
    // The area still knows it was refused: its icon and its light depend on it.
    expect(notices.refusal()).not.toBeNull();
    sources.toldElsewhere.set(false);
    expect(notices.shown()).toContain('aprove este aparelho');
  });

  it('takes the answer to a touch away by itself, each one with its whole time', () => {
    vi.useFakeTimers();
    try {
      const { sources, notices } = setup('live');
      TestBed.runInInjectionContext(() => notices.watchTouch());
      sources.touch.set('first');
      TestBed.tick();
      vi.advanceTimersByTime(TOUCH_NOTICE_MS - 1);
      sources.touch.set('second');
      TestBed.tick();
      vi.advanceTimersByTime(TOUCH_NOTICE_MS - 1);
      expect(sources.touch()).toBe('second');
      vi.advanceTimersByTime(1);
      expect(sources.touch()).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});
