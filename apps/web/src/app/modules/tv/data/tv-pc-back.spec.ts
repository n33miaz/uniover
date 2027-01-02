import { describe, expect, it, vi } from 'vitest';
import { TvPcBack } from './tv-pc-back';

describe('TvPcBack', () => {
  it('does not throw when tell is called without listeners', () => {
    const back = new TvPcBack();

    expect(() => back.tell()).not.toThrow();
  });

  it('notifies listeners in subscription order on every tell call', () => {
    const back = new TvPcBack();
    const calls: string[] = [];

    back.listen(() => calls.push('first'));
    back.listen(() => calls.push('second'));

    back.tell();
    back.tell();

    expect(calls).toEqual(['first', 'second', 'first', 'second']);
  });

  it('does not replay previous notifications to later listeners', () => {
    const back = new TvPcBack();
    const laterListener = vi.fn();

    back.tell();
    back.listen(laterListener);

    expect(laterListener).not.toHaveBeenCalled();

    back.tell();
    expect(laterListener).toHaveBeenCalledTimes(1);
  });
});
