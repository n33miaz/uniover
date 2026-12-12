import { TestBed } from '@angular/core/testing';
import { makeTv } from '../tv-test-kit';
import { MAIN_EXTRAS_MAX } from './tv-extras';
import { TvPrefs } from './tv-prefs';
import { TvRoundKeys } from './tv-round-keys';
import { TvSelection } from './tv-selection';

const ALL = ['INPUT', 'GUIDE', 'INFO', 'TOOLS', 'RED', 'BLUE'].map((key) => `tv.key.${key}`);

describe('TvRoundKeys', () => {
  const keys = () => TestBed.inject(TvRoundKeys);
  const prefs = () => TestBed.inject(TvPrefs);
  const useTv = (kind: 'android' | 'samsung', declared: readonly string[] = ALL) => {
    TestBed.inject(TvSelection).setTvs([
      makeTv('tv', {
        isDefault: true,
        kind,
        capabilities: ['tv.remote', `tv.kind.${kind}`, 'tv.key.v3', ...declared],
      }),
    ]);
  };
  const names = (list: readonly { key: string }[]) => list.map((extra) => extra.key);

  beforeEach(() => localStorage.clear());
  afterEach(() => {
    prefs().reset();
    localStorage.clear();
  });

  it('counts the fixed buttons: back, home and gear, plus the three media keys, on every TV', () => {
    useTv('android');
    expect(keys().base()).toBe(6);
    prefs().set({ showMedia: false });
    expect(keys().base()).toBe(3);
    useTv('samsung');
    expect(keys().base()).toBe(3);
    prefs().set({ showMedia: true });
    expect(keys().base()).toBe(6);
  });

  it('leaves the six-key grid alone on both kinds of TV (mute and keyboard live above the pills)', () => {
    useTv('samsung');
    expect(keys().shown()).toEqual([]);
    useTv('android');
    expect(keys().shown()).toEqual([]);
  });

  it('sends what is not on the main screen to "Mais botões"', () => {
    useTv('samsung');
    expect(names(keys().more())).toEqual(['INPUT', 'GUIDE', 'INFO', 'TOOLS', 'RED', 'BLUE']);
    useTv('android');
    expect(names(keys().more())).toEqual(['INPUT', 'GUIDE', 'INFO', 'TOOLS', 'RED', 'BLUE']);
  });

  it('chooses an extra and lets the grid complete itself around it', () => {
    useTv('samsung');
    keys().toggle('BLUE');
    // Seis fixos mais um escolhido abrem uma fileira: os mais importantes da TV a fecham.
    expect(names(keys().shown())).toEqual(['BLUE', 'INPUT', 'GUIDE']);
    expect(keys().chosen()).toEqual(['BLUE']);
    keys().toggle('RED');
    expect(names(keys().shown())).toEqual(['BLUE', 'RED', 'INPUT']);
    expect((keys().base() + keys().shown().length) % keys().columns()).toBe(0);
  });

  it('takes a choice back, and goes back to automatic when none is left', () => {
    useTv('samsung');
    keys().toggle('BLUE');
    keys().toggle('BLUE');
    expect(keys().chosen()).toEqual([]);
    expect(prefs().extraKeys()).toBeNull();
    expect(keys().shown()).toEqual([]);
  });

  it('ignora escolhas de teclas que a TV atual não declara, inclusive no limite da grade', () => {
    useTv('samsung');
    prefs().set({ extraKeys: ['GUIDE', 'INFO', 'TOOLS', 'RED', 'BLUE'] });
    useTv('android', ['tv.key.INPUT']);
    expect(keys().chosen()).toEqual([]);
    expect(names(keys().shown())).not.toContain('GUIDE');
  });

  it('refuses a choice the grid could not complete, and one past the main screen limit', () => {
    useTv('samsung', ['tv.key.RED']);
    // Só o vermelho (e a Fonte, que a Samsung sempre tem): uma escolha (sete) pediria mais duas para fechar a fileira.
    expect(keys().canToggle('RED')).toBe(false);

    useTv(
      'android',
      ['INPUT', 'GUIDE', 'INFO', 'TOOLS', 'RED', 'BLUE', 'GREEN', 'YELLOW', 'EXIT', 'STOP'].map(
        (key) => `tv.key.${key}`,
      ),
    );
    prefs().set({
      extraKeys: ['INPUT', 'GUIDE', 'INFO', 'TOOLS', 'RED', 'BLUE', 'GREEN', 'YELLOW'],
    });
    expect(keys().chosen()).toHaveLength(MAIN_EXTRAS_MAX);
    expect(keys().canToggle('EXIT')).toBe(false);
    expect(keys().canToggle('GUIDE')).toBe(true);
  });

  it('keeps three columns whatever the size, the pill layout or the media keys', () => {
    useTv('android');
    expect(keys().columns()).toBe(3);
    prefs().set({ buttonSize: 'large' });
    expect(keys().columns()).toBe(3);
    prefs().set({ pillLayout: 'row' });
    expect(keys().columns()).toBe(3);
    prefs().set({ showMedia: false });
    expect(keys().columns()).toBe(3);
  });

  it('never leaves an empty cell, whatever the agent declares and the person picks', () => {
    for (const kind of ['android', 'samsung'] as const) {
      for (const declared of [[], ALL]) {
        for (const buttonSize of ['compact', 'comfortable', 'large'] as const) {
          for (const pillLayout of ['sides', 'row'] as const) {
            for (const showMedia of [true, false]) {
              useTv(kind, declared);
              prefs().set({ buttonSize, pillLayout, showMedia });
              const total = keys().base() + keys().shown().length;
              const label = JSON.stringify({
                kind,
                declared: declared.length,
                buttonSize,
                pillLayout,
                showMedia,
              });
              expect(total % keys().gridColumns(), label).toBe(0);
            }
          }
        }
      }
    }
  });

  it('keeps a Samsung from an old agent complete in the large size with no extras', () => {
    useTv('samsung', []);
    prefs().set({ buttonSize: 'large' });
    expect(keys().shown()).toEqual([]);
    expect(keys().gridColumns()).toBe(3);
  });
});
