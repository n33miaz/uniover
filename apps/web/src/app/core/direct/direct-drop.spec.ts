import { afterEach, describe, expect, it, vi } from 'vitest';
import { describeDrop, type DirectDropEvent } from './direct-drop';
import type { Link } from './direct-link';

interface States {
  connectionState?: string;
  iceConnectionState?: string;
  sctp?: { state: string } | null;
}

const linkOf = (connection: States) => ({ connection }) as unknown as Link;

const connected: States = {
  connectionState: 'connected',
  iceConnectionState: 'completed',
  sctp: { state: 'connected' },
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe('describeDrop', () => {
  it('reports the event, the states, the times and how the page was', () => {
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);

    expect(describeDrop(linkOf(connected), 'input-close', 42, 1500)).toStrictEqual({
      e: 'input-close',
      cs: 'connected',
      is: 'completed',
      ss: 'connected',
      rtt: 42,
      ms: 1500,
      vis: true,
      on: true,
    });
  });

  it.each<DirectDropEvent>([
    'input-close',
    'pointer-close',
    'connection-failed',
    'connection-closed',
    'disconnected',
    'stalled',
    'bye',
  ])('keeps `%s` as the event', (event) => {
    expect(describeDrop(linkOf(connected), event, null, 0).e).toBe(event);
  });

  it('reads the states of each call, not those of an earlier one', () => {
    const states: States = { ...connected };
    const link = linkOf(states);
    const before = describeDrop(link, 'disconnected', null, 0);
    states.connectionState = 'failed';
    states.iceConnectionState = 'disconnected';
    states.sctp = { state: 'closed' };

    expect(describeDrop(link, 'connection-failed', null, 0)).toMatchObject({
      cs: 'failed',
      is: 'disconnected',
      ss: 'closed',
    });
    expect(before).toMatchObject({ cs: 'connected', is: 'completed', ss: 'connected' });
  });

  it.each([
    ['no SCTP transport', { ...connected, sctp: null }, ['connected', 'completed', null]],
    ['no state at all', {}, [null, null, null]],
  ] as const)('answers null for what is missing: %s', (_, states, expected) => {
    const drop = describeDrop(linkOf(states), 'bye', null, 0);

    expect([drop.cs, drop.is, drop.ss]).toStrictEqual(expected);
  });

  it.each([null, 0])('keeps a round trip of %s', (rtt) => {
    expect(describeDrop(linkOf(connected), 'stalled', rtt, 0).rtt).toBe(rtt);
  });

  it.each([
    [0, 0],
    [0.4, 0],
    [0.5, 1],
    [1499.6, 1500],
    [-1, 0],
    [-5000, 0],
  ])('tells a silence of %s ms as %s', (silent, told) => {
    expect(describeDrop(linkOf(connected), 'stalled', null, silent).ms).toBe(told);
  });

  it('says that the page was hidden', () => {
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');

    expect(describeDrop(linkOf(connected), 'disconnected', null, 0).vis).toBe(false);
  });

  it('says that the browser was offline', () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);

    expect(describeDrop(linkOf(connected), 'connection-closed', null, 0).on).toBe(false);
  });
});
