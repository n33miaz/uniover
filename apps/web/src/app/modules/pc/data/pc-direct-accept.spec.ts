import {
  FAKE_TIMERS,
  openChannel,
  openWithFakeTimers,
  setup,
  stopAndRestoreClock,
} from './pc-direct-test-kit';

afterEach(stopAndRestoreClock);

describe('PcDirect when the PC waits for its owner to accept (`wait`)', () => {
  it('follows what the agent says on the input channel', async () => {
    const { direct, connections } = setup();
    const { input } = await openChannel(direct, connections);
    expect(direct.waitsForAccept()).toBe(false);

    input.receive({ k: 'wait', on: true });
    expect(direct.waitsForAccept()).toBe(true);
    expect(direct.mode()).toBe('direct');

    input.receive({ k: 'wait', on: false });
    expect(direct.waitsForAccept()).toBe(false);
  });

  it('ignores a `wait` without a yes or a no', async () => {
    const { direct, connections } = setup();
    const { input } = await openChannel(direct, connections);

    input.receive({ k: 'wait' });
    input.receive({ k: 'wait', on: 'true' });
    expect(direct.waitsForAccept()).toBe(false);

    input.receive({ k: 'wait', on: true });
    input.receive({ k: 'wait' });
    expect(direct.waitsForAccept()).toBe(true);
  });

  it('ends when the channel drops', async () => {
    const { direct, connections } = setup();
    const { input } = await openChannel(direct, connections);
    input.receive({ k: 'wait', on: true });

    input.close();

    expect(direct.waitsForAccept()).toBe(false);
  });

  it('ends when the page leaves the PC', async () => {
    const { direct, connections } = setup();
    const { input } = await openChannel(direct, connections);
    input.receive({ k: 'wait', on: true });

    direct.stop();

    expect(direct.waitsForAccept()).toBe(false);
  });

  it.each([true, false])(
    'after a renewal the new channel says it (still waiting: %s)',
    async (still) => {
      vi.useFakeTimers(FAKE_TIMERS);
      const { direct, connections } = setup();
      const first = await openWithFakeTimers(direct, connections, 0, 50);
      first.channel('input').receive({ k: 'wait', on: true });
      await vi.advanceTimersByTimeAsync(22_000);
      const next = connections[1]!;
      next.channel('pointer').open();
      next.channel('input').open();
      await vi.advanceTimersByTimeAsync(10);
      expect(direct.waitsForAccept()).toBe(true);

      next.channel('input').receive({ k: 'ready', life: 600 });
      if (still) next.channel('input').receive({ k: 'wait', on: true });
      await vi.advanceTimersByTimeAsync(10);

      expect(direct.waitsForAccept()).toBe(still);
    },
  );
});
