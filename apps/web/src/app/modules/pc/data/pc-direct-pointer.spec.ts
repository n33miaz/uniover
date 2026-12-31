import { TestBed } from '@angular/core/testing';
import { DirectUsage } from '../../../core/direct/direct-usage';
import { POINTER_TAIL_MS } from './pc-direct';
import { openChannel, setup, stopAndRestoreClock } from './pc-direct-test-kit';

afterEach(stopAndRestoreClock);

describe('PcDirect pointer', () => {
  it('counts what the channel carried for the parity reading, and reports it when the channel closes', async () => {
    const { direct, connections } = setup();
    const usage = TestBed.inject(DirectUsage);
    const note = vi.spyOn(usage, 'note');
    const flushUsage = vi.spyOn(usage, 'flush').mockImplementation(() => undefined);
    const { input } = await openChannel(direct, connections);

    direct.sendPointer(4, 2, 0, 0);
    const key = direct.command('pc.key.v1', { key: 'A' });
    const sent = input.last('cmd')!;
    input.receive({ k: 'ack', i: sent['i'], ok: true });
    await key;
    expect(note.mock.calls).toEqual([['s1'], ['s1']]);

    direct.stop();
    expect(flushUsage).toHaveBeenCalledWith({ ended: 's1', keepalive: false });
  });

  it('sends accumulated totals with a growing sequence number', async () => {
    const { direct, connections } = setup();
    const { pointer } = await openChannel(direct, connections);
    direct.sendPointer(10, 5, 0, 0);
    direct.sendPointer(-3, 0, 0, 120);

    expect(pointer.sent.filter((m) => m['k'] === 'ptr')).toEqual([
      { k: 'ptr', s: 1, x: 10, y: 5, w: 0, h: 0 },
      { k: 'ptr', s: 2, x: 7, y: 5, w: 0, h: 120 },
    ]);
  });

  it('marks a still message as the heartbeat of a held button', async () => {
    const { direct, connections } = setup();
    const { pointer } = await openChannel(direct, connections);
    direct.sendPointer(0, 0, 0, 0);

    expect(pointer.sent.filter((m) => m['k'] === 'ptr')[0]).toEqual({
      k: 'ptr',
      s: 1,
      x: 0,
      y: 0,
      w: 0,
      h: 0,
      hb: 1,
    });
  });

  it('repeats the last total once after a pause, so a lost message does not lose the path', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const { direct, connections } = setup();
    direct.start();
    await vi.advanceTimersByTimeAsync(10);
    const connection = connections[0]!;
    connection.channel('pointer').open();
    connection.channel('input').open();
    await vi.advanceTimersByTimeAsync(10);
    connection.channel('input').receive({ k: 'ready' });
    await vi.advanceTimersByTimeAsync(10);
    const pointer = connection.channel('pointer');
    direct.sendPointer(4, 0, 0, 0);
    await vi.advanceTimersByTimeAsync(POINTER_TAIL_MS + 5);

    expect(pointer.sent.filter((m) => m['k'] === 'ptr')).toEqual([
      { k: 'ptr', s: 1, x: 4, y: 0, w: 0, h: 0 },
      { k: 'ptr', s: 1, x: 4, y: 0, w: 0, h: 0 },
    ]);
  });

  it('skips a message when the channel buffer is full (the next total covers it)', async () => {
    const { direct, connections } = setup();
    const { pointer } = await openChannel(direct, connections);
    pointer.bufferedAmount = 1_000_000;
    direct.sendPointer(5, 0, 0, 0);
    pointer.bufferedAmount = 0;
    direct.sendPointer(5, 0, 0, 0);

    expect(pointer.sent.filter((m) => m['k'] === 'ptr')).toEqual([
      { k: 'ptr', s: 2, x: 10, y: 0, w: 0, h: 0 },
    ]);
  });

  it('the totals start over with each new channel', async () => {
    const { direct, connections } = setup();
    const first = await openChannel(direct, connections);
    direct.sendPointer(50, 0, 0, 0);
    direct.stop();
    const second = await openChannel(direct, connections, 1);
    direct.sendPointer(1, 0, 0, 0);

    expect(first.pointer.sent.filter((m) => m['k'] === 'ptr')[0]).toMatchObject({ s: 1, x: 50 });
    expect(second.pointer.sent.filter((m) => m['k'] === 'ptr')[0]).toEqual({
      k: 'ptr',
      s: 1,
      x: 1,
      y: 0,
      w: 0,
      h: 0,
    });
  });
});
