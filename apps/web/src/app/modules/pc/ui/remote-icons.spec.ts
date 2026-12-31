import type { RemoteId } from '../data/pc-remotes';
import { REMOTE_ICON, muteIcon, remoteButtonIcon } from './remote-icons';

/** Starts with a move command and holds only SVG path characters. */
const SVG_PATH = /^M[\d\sMmLlHhVvCcSsQqTtAaZz.,-]+$/;

/** A record so that a new `RemoteId` does not compile until it is listed here. */
const REMOTE_IDS: Readonly<Record<RemoteId, true>> = {
  navegador: true,
  youtube: true,
  netflix: true,
  spotify: true,
  vlc: true,
  'teclado-numerico': true,
};

describe('remote icons', () => {
  it('provides an SVG path for every remote id', () => {
    for (const id of Object.keys(REMOTE_IDS) as RemoteId[]) {
      expect(REMOTE_ICON[id], id).toMatch(SVG_PATH);
    }
  });

  it('shows the speaker with sound when the PC reports it is not muted', () => {
    const soundOn = muteIcon(false);

    expect(soundOn).toMatch(SVG_PATH);
    expect(soundOn).not.toBe(muteIcon(true));
  });

  it('shows the mute button icon when the PC is muted or has not reported yet', () => {
    const mute = remoteButtonIcon('mute');

    expect(mute).toMatch(SVG_PATH);
    expect(muteIcon(true)).toBe(mute!);
    expect(muteIcon(undefined)).toBe(mute!);
  });

  it('returns an SVG path for known button ids', () => {
    const ids = [
      'mute',
      'volume-up',
      'fullscreen',
      'exit-fullscreen',
      'enter',
      'backspace',
      'stop',
    ];

    for (const id of ids) {
      expect(remoteButtonIcon(id), id).toMatch(SVG_PATH);
    }
  });

  it('returns undefined for an unknown button id', () => {
    expect(remoteButtonIcon('unknown-button')).toBeUndefined();
  });
});
