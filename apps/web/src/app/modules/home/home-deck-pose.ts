/** How a card of the home is drawn by its distance from the centre. */
export interface DeckPose {
  readonly scale: number;
  readonly opacity: number;
  /** The icon goes a little further than its card, in px, and leans the same way, in degrees. */
  readonly shift: number;
  readonly tilt: number;
}

/** A pose on the way, at this part of it. */
export interface DeckStop {
  readonly offset: number;
  readonly pose: DeckPose;
}

/** The pose at a distance from the centre, in cards: negative to the left. Past one card nothing changes any more. */
export function poseAt(distance: number): DeckPose {
  const side = Math.max(-1, Math.min(1, distance));
  const far = Math.abs(side);
  return { scale: 1 - 0.1 * far, opacity: 1 - 0.45 * far, shift: 46 * side, tilt: 7 * side };
}

/**
 * The poses of one card while the deck goes from one position to another, both in cards. Between two stops every value
 * changes in a straight line, so the browser can draw the way by itself; it bends only in the centre and one card away.
 * Empty for a card that stays away the whole way.
 */
export function stopsOf(index: number, from: number, to: number): readonly DeckStop[] {
  const way = to - from;
  const [first, last] = [index - from, index - to];
  if (!way || (Math.min(Math.abs(first), Math.abs(last)) >= 1 && first * last > 0)) return [];
  const bends = [index - 1, index, index + 1]
    .map((position) => (position - from) / way)
    .filter((offset) => offset > 0 && offset < 1)
    .sort((a, b) => a - b);
  return [0, ...bends, 1].map((offset) => ({ offset, pose: poseAt(first - way * offset) }));
}
