import { TvItem } from './system-api';
import {
  FOCUS_CATALOG_CAPABILITY,
  FOCUS_CLOSES_CAPABILITY,
  LEGACY_DEFAULT_TV_NAME,
  MAINTENANCE_CAPABILITY,
  NAME_MAX,
  editableNickname,
  sameSet,
} from './tv-edit-sheet-model';

const TV: TvItem = {
  id: 'tv-1',
  name: 'Sala',
  isDefault: false,
  agentSlug: 'pc-sala',
  kind: 'android',
  online: true,
  capabilities: [],
  allowBackgroundAppClosing: false,
};

describe('tv edit sheet model', () => {
  describe('editableNickname', () => {
    it('uses the nickname when present, including an explicitly empty nickname', () => {
      expect(editableNickname({ ...TV, nickname: 'Sala de estar' })).toBe('Sala de estar');
      expect(editableNickname({ ...TV, nickname: '' })).toBe('');
    });

    it('treats a null nickname and the legacy default name as no custom nickname', () => {
      expect(editableNickname({ ...TV, nickname: null })).toBe('');
      expect(editableNickname({ ...TV, name: LEGACY_DEFAULT_TV_NAME })).toBe('');
    });

    it('falls back to the TV name for older responses and handles no TV', () => {
      const legacyTv = { ...TV };
      delete legacyTv.nickname;
      expect(editableNickname(legacyTv)).toBe('Sala');
      expect(editableNickname(null)).toBe('');
    });
  });

  describe('capabilities and name limit', () => {
    it('exports the stable focus-mode and maintenance capability identifiers', () => {
      expect(FOCUS_CLOSES_CAPABILITY).toBe('tv.focus-closes-background.v1');
      expect(FOCUS_CATALOG_CAPABILITY).toBe('tv.focus-catalog.v1');
      expect(MAINTENANCE_CAPABILITY).toBe('tv.maintenance.v1');
    });

    it('uses the API nickname limit and legacy default', () => {
      expect(NAME_MAX).toBe(60);
      expect(LEGACY_DEFAULT_TV_NAME).toBe('TV');
    });
  });

  describe('sameSet', () => {
    it('treats order as irrelevant while requiring every value to match', () => {
      expect(sameSet(['app.one', 'app.two'], ['app.two', 'app.one'])).toBe(true);
      expect(sameSet(['app.one', 'app.two'], ['app.one', 'app.three'])).toBe(false);
    });

    it('handles empty and different-sized lists', () => {
      expect(sameSet([], [])).toBe(true);
      expect(sameSet([], ['app.one'])).toBe(false);
      expect(sameSet(['app.one'], ['app.one', 'app.two'])).toBe(false);
    });
  });
});
