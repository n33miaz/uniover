import { makeTv } from '../tv-test-kit';
import { parseTv } from './tv-types';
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

  it('says off when the TV itself reported standby to the phone', () => {
    const read = { ...nothingRead, power: 'off' as const, mode: 'standby' as const };

    expect(hiddenInfo(silent, true, read).title).toBe('Desligada');
  });

  it.each(['off', null, undefined] as const)(
    'does not call a TV off when only its silence says so (mode %s)',
    (mode) => {
      const info = hiddenInfo(silent, true, { ...nothingRead, power: 'off', mode });

      expect(info.title).toBe('Sem resposta');
    },
  );

  it.each([
    ['no link', undefined],
    ['an unfamiliar link version', { version: 99, state: 'ready' }],
    ['an unfamiliar link state', { version: 1, state: 'something_new' }],
  ])('blames the connection, not the power, of an offline PC with %s', (_, link) => {
    const tv = parseTv({ ...makeTv('casa', { online: false }), link })!;
    const info = hiddenInfo(tv);

    expect(info.reason).toBe('pc-off');
    expect(info.title).toBe('PC sem conexão');
    expect(info.fix).toBe('Ligue o PC, confira a internet e abra o UniOver nele.');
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

  it('says that the PC of the TV is on another one, and who can bring it back', () => {
    const away = makeTv('1', { appOnly: true, away: true, agentSlug: null, online: false });
    expect(hiddenInfo({ ...away, isOwner: true })).toMatchObject({
      title: 'PC em outra TV',
      fix: 'Escolha esta TV para trazer o PC.',
    });
    expect(hiddenInfo({ ...away, isOwner: false }).fix).toBe('Só o dono da TV pode trazer o PC.');
    // The phone goes first, where it may pair with the TV or already controls it.
    expect(hiddenInfo({ ...away, isOwner: true }, true).title).toBe('Falta conectar este celular');
    expect(hiddenInfo({ ...away, link: 'tv_unresponsive' }).title).toBe('Sem resposta');
  });
});
