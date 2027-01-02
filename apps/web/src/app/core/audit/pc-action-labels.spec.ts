import { knownActionLabel } from '../../modules/settings/audit-labels';
import { pcActionLabel } from './pc-action-labels';

const SHARING = [
  'pc_share_created',
  'pc_share_revoked',
  'pc_share_accepted',
  'pc_member_changed',
  'pc_member_removed',
  'pc_member_left',
];

describe('pcActionLabel', () => {
  it.each([...SHARING, 'pc_lock', 'pc_shutdown_failed', 'pc_screen_opened'])(
    'names %s with the words of the activities page',
    (code) => {
      expect(pcActionLabel(code)).toBeTruthy();
      expect(pcActionLabel(code)).toBe(knownActionLabel(code));
    },
  );

  it.each([
    ['pc_files_sent', 'Envio de arquivo ao PC iniciado'],
    ['pc_files_sent_refused', 'Envio de arquivo ao PC recusado'],
  ])('maps the file action %s to its own words, on both entry points', (code, words) => {
    expect(pcActionLabel(code)).toBe(words);
    expect(knownActionLabel(code)).toBe(words);
  });

  it('leaves the other sources and the codes it does not know to whoever asked', () => {
    expect(pcActionLabel('tv.key')).toBeNull();
    expect(pcActionLabel('pc_something_new')).toBeNull();
    expect(pcActionLabel(' pc_lock')).toBeNull();
    expect(knownActionLabel(' pc_lock')).toBeNull();
  });
});
