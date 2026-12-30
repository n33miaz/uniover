import { isOwnTv } from './tv-ownership';

describe('isOwnTv', () => {
  it('returns true for an owner without an agent slug', () => {
    expect(isOwnTv({ agentSlug: null, isOwner: true })).toBe(true);
  });

  it('returns true for a non-null agent slug when isOwner is omitted', () => {
    expect(isOwnTv({ agentSlug: 'agent' })).toBe(true);
  });

  it('returns true for a non-null agent slug when isOwner is false', () => {
    expect(isOwnTv({ agentSlug: 'agent', isOwner: false })).toBe(true);
  });

  it('returns false for a null agent slug when isOwner is false', () => {
    expect(isOwnTv({ agentSlug: null, isOwner: false })).toBe(false);
  });

  it('returns false for a null agent slug when isOwner is omitted', () => {
    expect(isOwnTv({ agentSlug: null })).toBe(false);
  });
});
