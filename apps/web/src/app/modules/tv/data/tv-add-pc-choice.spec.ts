import type { AddPc } from './tv-add-api';
import { PcClaims, bestPc, pcChoosable, pcState } from './tv-add-pc-choice';

const pc = (slug: string, over: Partial<AddPc> = {}): AddPc => ({
  slug,
  name: slug,
  online: true,
  ...over,
});

const claims = (over: Partial<PcClaims> = {}): PcClaims => ({
  taken: new Set(),
  refused: new Set(),
  created: undefined,
  ...over,
});

describe('PC choice of the add flow', () => {
  it('tells the state of an own PC', () => {
    const taken = claims({ taken: new Set(['a']) });
    expect(pcState(pc('a'), claims())).toBe('ready');
    expect(pcState(pc('a', { online: false }), claims())).toBe('off');
    expect(pcState(pc('a', { tvId: null }), claims())).toBe('no-tv');
    expect(pcState(pc('a'), taken)).toBe('taken');
    expect(pcState(pc('a'), { ...taken, created: 'a' })).toBe('ready');
  });

  it('tells the state of a shared PC', () => {
    const shared = pc('a', { shared: true });
    expect(pcState(shared, claims({ taken: new Set(['a']) }))).toBe('ready');
    expect(pcState({ ...shared, inUse: true }, claims())).toBe('taken');
    expect(pcState(shared, claims({ refused: new Set(['a']) }))).toBe('taken');
  });

  it('leaves out PCs that are off, refused, busy or without a TV to give', () => {
    expect(pcChoosable(pc('a'), new Set())).toBe(true);
    expect(pcChoosable(pc('a'), new Set(['a']))).toBe(false);
    expect(pcChoosable(pc('a', { online: false }), new Set())).toBe(false);
    expect(pcChoosable(pc('a', { tvId: null }), new Set())).toBe(false);
    expect(pcChoosable(pc('a', { shared: true, inUse: true }), new Set())).toBe(false);
  });

  it('prefers a ready own PC, then another own one, then a shared one', () => {
    const list = [pc('shared', { shared: true }), pc('busy'), pc('free')];
    const busy = claims({ taken: new Set(['busy']) });
    expect(bestPc(list, busy)?.slug).toBe('free');
    expect(bestPc(list, busy, list[2])?.slug).toBe('busy');
    expect(bestPc(list.slice(0, 1), busy)?.slug).toBe('shared');
    expect(bestPc([], busy)).toBeNull();
  });
});
