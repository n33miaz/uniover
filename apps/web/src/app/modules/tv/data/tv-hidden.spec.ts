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

    expect(hiddenInfo(tv, true).title).toBe('Falta conectar este celular');
    expect(hiddenInfo({ ...tv, link: 'tv_unresponsive' }, true).title).toBe('Sem resposta');
  });

  const phoneTv = makeTv('sala', { appOnly: true, agentSlug: null, online: false });
  const silent = { ...phoneTv, link: 'tv_unresponsive' as const };
  const nothingRead = { needsPairing: false, needsPermission: false, power: 'unknown' as const };

  it('does not call a silent TV off', () => {
    const info = hiddenInfo(silent, true, nothingRead);

    expect(info.title).toBe('Sem resposta');
    expect(info.fix).toBe('Ligue a TV e use o mesmo Wi-Fi.');
  });

  it('says off when the phone read the TV as off', () => {
    expect(hiddenInfo(silent, true, { ...nothingRead, power: 'off' }).title).toBe('Desligada');
  });

  it.each(['tv_off', 'tv_standby'] as const)('says off when the link reads %s', (link) => {
    expect(hiddenInfo({ ...phoneTv, link }, true).title).toBe('Desligada');
  });

  it('names the missing permission of the phone', () => {
    const info = hiddenInfo(silent, true, { ...nothingRead, needsPermission: true });

    expect(info.title).toBe('Falta a permissão de rede');
    expect(info.fix).toBe('Permita que o app acesse a rede local nas configurações do Android.');
  });

  it('names the missing pairing of a TV that no longer accepts this phone', () => {
    const info = hiddenInfo(silent, true, { ...nothingRead, needsPairing: true });

    expect(info.title).toBe('Falta conectar este celular');
  });
});
