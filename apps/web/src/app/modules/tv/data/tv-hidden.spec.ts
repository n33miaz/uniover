import { makeTv } from '../tv-test-kit';
import { controllableTv, hiddenInfo } from './tv-hidden';

describe('controllableTv', () => {
  it.each(['ready', 'tv_off', 'tv_standby', 'tv_sleep'] as const)(
    'trusts the link %s over a list that still says offline',
    (link) => {
      expect(controllableTv(makeTv('casa', { link, online: false }))).toBe(true);
    },
  );

  it.each(['pc_offline', 'tv_unresponsive'] as const)(
    'trusts the link %s over a list that still says online',
    (link) => {
      expect(controllableTv(makeTv('casa', { link, online: true }))).toBe(false);
    },
  );

  it.each(['unknown', null, undefined] as const)(
    'follows the list when the link confirms nothing (%s)',
    (link) => {
      expect(controllableTv(makeTv('casa', { link, online: true }))).toBe(true);
      expect(controllableTv(makeTv('casa', { link, online: false }))).toBe(false);
    },
  );
});

describe('hiddenInfo', () => {
  it('does not ask to pair again a TV this phone already paired and that is only silent', () => {
    const tv = makeTv('sala', { appOnly: true, agentSlug: null, online: false });

    expect(hiddenInfo(tv, true).title).toBe('Falta parear');
    expect(hiddenInfo({ ...tv, link: 'tv_unresponsive' }, true).title).toBe(
      'A TV não responde ao celular',
    );
  });
});
