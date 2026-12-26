import { DirectNotSent } from './direct-failure';
import type { Link } from './direct-link';
import { MAX_ABS_SEQ } from './direct-messages';
import { DirectPointerStream, POINTER_TAIL_MS } from './direct-pointer';
import type { DirectUsage } from './direct-usage';

const TARGET = { m: 1, l: 7, u: 100, v: 200, w: 1920, h: 1080 };
/** The largest backlog of the pointer channel that still takes a message. */
const BUFFER_LIMIT = 16_384;

function setup() {
  const sent: Record<string, unknown>[] = [];
  const pointer = {
    readyState: 'open',
    bufferedAmount: 0,
    send: vi.fn((text: string) => {
      sent.push(JSON.parse(text) as Record<string, unknown>);
    }),
  };
  const note = vi.fn();
  const stream = new DirectPointerStream({ note } as unknown as DirectUsage);
  const link = { pointer, sessionId: 's1' } as unknown as Link;
  const move = (dx: number, serving = () => true) => stream.move(link, dx, 0, 0, 0, serving);
  return { stream, link, pointer, sent, note, move };
}

describe('DirectPointerStream', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('still sends with the backlog exactly at the limit, and skips one byte above it', () => {
    const { stream, link, pointer, sent, move } = setup();
    pointer.bufferedAmount = BUFFER_LIMIT;
    move(1);
    stream.absolute(link, TARGET);
    pointer.bufferedAmount = BUFFER_LIMIT + 1;
    move(1);
    stream.absolute(link, TARGET);

    expect(sent.map((message) => message['k'])).toEqual(['ptr', 'abs']);
    expect(stream.lastAbsolute).toBe(1);
  });

  it('counts the movement of a channel that is not open, and sends nothing over it', () => {
    const { stream, link, pointer, sent, move } = setup();
    pointer.readyState = 'closing';
    move(3);
    stream.absolute(link, TARGET);

    expect(sent).toEqual([]);
    expect(stream.snapshot()).toEqual({ s: 1, x: 3, y: 0, w: 0, h: 0 });
    expect(stream.lastAbsolute).toBe(0);
  });

  it('swallows a send that fails and does not spend the position number', () => {
    const { stream, link, pointer, note, move } = setup();
    pointer.send.mockImplementation(() => {
      throw new Error('closed');
    });

    expect(() => move(1)).not.toThrow();
    note.mockClear();
    expect(() => stream.absolute(link, TARGET)).not.toThrow();
    expect(stream.lastAbsolute).toBe(0);
    expect(note).not.toHaveBeenCalled();
  });

  it('sends the last position number and refuses the one after it', () => {
    const { stream, link, sent } = setup();
    // Two billion sends are not practical: the counter starts next to the limit.
    (stream as unknown as { absSeq: number }).absSeq = MAX_ABS_SEQ - 1;

    stream.absolute(link, TARGET);
    expect(sent).toEqual([{ k: 'abs', s: MAX_ABS_SEQ, ...TARGET }]);
    expect(() => stream.absolute(link, TARGET)).toThrow(DirectNotSent);
    expect(sent).toHaveLength(1);
  });

  it('starts the totals over on reset and keeps numbering the positions', () => {
    const { stream, link, move } = setup();
    move(5);
    stream.absolute(link, TARGET);
    stream.reset();

    expect(stream.snapshot()).toEqual({ s: 0, x: 0, y: 0, w: 0, h: 0 });
    expect(stream.lastAbsolute).toBe(1);
  });

  it('repeats only the latest total, one pause after the last movement', () => {
    const { sent, move } = setup();
    move(1);
    vi.advanceTimersByTime(POINTER_TAIL_MS - 1);
    move(1);
    vi.advanceTimersByTime(POINTER_TAIL_MS - 1);
    expect(sent).toHaveLength(2);
    vi.advanceTimersByTime(1);

    expect(sent.map((message) => message['s'])).toEqual([1, 2, 2]);
  });

  it('repeats a heartbeat as a plain total', () => {
    const { sent, move } = setup();
    move(0);
    vi.advanceTimersByTime(POINTER_TAIL_MS);

    expect(sent.map((message) => message['hb'])).toEqual([1, undefined]);
  });

  it('does not repeat over a channel that is no longer in use', () => {
    const { sent, move } = setup();
    move(1, () => false);
    vi.advanceTimersByTime(POINTER_TAIL_MS);

    expect(sent).toHaveLength(1);
  });

  it('drops the pending repeat when stopped', () => {
    const { stream, sent, move } = setup();
    move(1);
    stream.stop();

    expect(vi.getTimerCount()).toBe(0);
    expect(sent).toHaveLength(1);
  });
});
