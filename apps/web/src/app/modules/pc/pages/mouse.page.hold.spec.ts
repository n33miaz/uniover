import { signal } from '@angular/core';
import type { PcFailure } from '../data/pc-failure';
import { MousePageHold } from './mouse.page.hold';

function setup() {
  const answers: ((failure: PcFailure | null) => void)[] = [];
  const store = {
    dragging: signal(false),
    buttonBusy: false,
    pressEpoch: 0,
    startDrag: vi.fn(() => {
      store.pressEpoch++;
      return new Promise<PcFailure | null>((resolve) => answers.push(resolve));
    }),
    release: vi.fn(async (): Promise<PcFailure | null> => null),
  };
  const answer = async (failure: PcFailure | null) => {
    answers.shift()?.(failure);
    await Promise.resolve();
  };
  return { store, answer, hold: new MousePageHold(store) };
}

describe('MousePageHold', () => {
  it('shows the hold before the PC answers, and keeps it when the press went through', async () => {
    const { hold, store, answer } = setup();
    expect(hold.holding()).toBe(false);
    hold.startHold();
    expect(store.startDrag).toHaveBeenCalledTimes(1);
    expect(hold.holding()).toBe(true);
    await answer(null);
    expect(hold.holding()).toBe(true);
  });

  it('releases its press once, and keeps trying since nobody else will', () => {
    const { hold, store } = setup();
    hold.startHold();
    hold.endHold();
    hold.endHold();
    expect(hold.holding()).toBe(false);
    expect(store.release.mock.calls).toEqual([[{ persistent: true }]]);
  });

  it('releases nothing when no finger pressed', () => {
    const { hold, store } = setup();
    hold.endHold();
    expect(store.release).not.toHaveBeenCalled();
  });

  it('does not take over a button that is already held, and still shows it', () => {
    const { hold, store } = setup();
    store.dragging.set(true);
    hold.startHold();
    hold.endHold();
    expect(hold.holding()).toBe(true);
    expect(store.startDrag).not.toHaveBeenCalled();
    expect(store.release).not.toHaveBeenCalled();
  });

  it('does not take over a press or a release that is on its way', () => {
    const { hold, store } = setup();
    store.buttonBusy = true;
    hold.startHold();
    hold.endHold();
    expect(hold.holding()).toBe(false);
    expect(store.startDrag).not.toHaveBeenCalled();
    expect(store.release).not.toHaveBeenCalled();
  });

  it('stops showing a press that failed, and the finger still releases it', async () => {
    const { hold, store, answer } = setup();
    hold.startHold();
    await answer({ kind: 'timeout', message: 'no answer' });
    expect(hold.holding()).toBe(false);
    hold.endHold();
    expect(store.release).toHaveBeenCalledTimes(1);
  });

  it('leaves a newer press alone', () => {
    const { hold, store } = setup();
    hold.startHold();
    store.pressEpoch++;
    hold.endHold();
    expect(hold.holding()).toBe(false);
    expect(store.release).not.toHaveBeenCalled();
  });

  it('follows its own press again after a newer one was left alone', () => {
    const { hold, store } = setup();
    hold.startHold();
    store.pressEpoch++;
    hold.endHold();
    hold.startHold();
    hold.endHold();
    expect(store.release).toHaveBeenCalledTimes(1);
  });
});
