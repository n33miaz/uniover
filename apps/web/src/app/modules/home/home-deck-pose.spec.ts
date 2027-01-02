// @vitest-environment node

import { describe, expect, it } from 'vitest';
import { poseAt, stopsOf } from './home-deck-pose';

describe('home deck pose', () => {
  it('is whole in the centre', () => {
    expect(poseAt(0)).toEqual({ scale: 1, opacity: 1, shift: 0, tilt: 0 });
  });

  it('is half of the way at half a card, and leans to its own side', () => {
    expect(poseAt(0.5)).toEqual({ scale: 0.95, opacity: 0.775, shift: 23, tilt: 3.5 });
    expect(poseAt(-0.5)).toEqual({ scale: 0.95, opacity: 0.775, shift: -23, tilt: -3.5 });
  });

  it('stops changing one card away', () => {
    expect(poseAt(1)).toEqual({ scale: 0.9, opacity: 0.55, shift: 46, tilt: 7 });
    expect(poseAt(3)).toEqual(poseAt(1));
    expect(poseAt(-3)).toEqual(poseAt(-1));
  });
});

describe('home deck stops', () => {
  const ways = (index: number, from: number, to: number) =>
    stopsOf(index, from, to).map(({ offset, pose }) => [offset, pose.scale]);

  it('to the next card: one leaves, the other comes, and the rest stay', () => {
    expect(ways(0, 0, 1)).toEqual([
      [0, 1],
      [1, 0.9],
    ]);
    expect(ways(1, 0, 1)).toEqual([
      [0, 0.9],
      [1, 1],
    ]);
    expect(ways(2, 0, 1)).toEqual([]);
  });

  it('over many cards: the ones between come and go', () => {
    expect(ways(2, 0, 4)).toEqual([
      [0, 0.9],
      [0.25, 0.9],
      [0.5, 1],
      [0.75, 0.9],
      [1, 0.9],
    ]);
    expect(ways(2, 4, 0)).toEqual(ways(2, 0, 4));
  });

  it('starts where the finger left it', () => {
    const [start, end] = stopsOf(0, 0.5, 0);
    expect(start).toEqual({ offset: 0, pose: poseAt(-0.5) });
    expect(end.pose.scale).toBe(1);
  });

  it('has nothing to do without a way', () => {
    expect(stopsOf(0, 1, 1)).toEqual([]);
  });
});
