import { TestBed } from '@angular/core/testing';
import { SessionState } from '../../../core/session/session-state';
import { makeTv } from '../tv-test-kit';
import { TvApi } from './tv-api';
import { TvPrefs } from './tv-prefs';
import { oneOfEach } from './tv-same';
import { TvSelection } from './tv-selection';
import { parseTv } from './tv-types';

const PHONE = makeTv('celular', { name: 'Sala', appOnly: true, agentSlug: null, sameAs: 'pc' });
const PC = makeTv('pc', { name: 'Sala', isDefault: true });
const QUARTO = makeTv('quarto', { name: 'Quarto' });

describe('two records of the same TV', () => {
  const ids = (byPhone: boolean, list = [PHONE, PC, QUARTO]) =>
    oneOfEach(list, () => byPhone).map((tv) => tv.id);

  it('reads the proof and where the PC is from the list of the API', () => {
    const dto = { ...PHONE, away: true };
    expect(parseTv(dto)).toMatchObject({ sameAs: 'pc', away: true });
    expect(parseTv({ ...dto, sameAs: null, away: false })).not.toHaveProperty('sameAs');
  });

  it('are one entry: the one of the way in use', () => {
    expect(ids(false)).toEqual(['pc', 'quarto']);
    expect(ids(true)).toEqual(['celular', 'quarto']);
  });

  it('show the record of the phone when the other is not in the list', () => {
    expect(ids(false, [PHONE, QUARTO])).toEqual(['celular', 'quarto']);
  });

  describe('on the page', () => {
    let selection: TvSelection;
    let prefs: TvPrefs;

    beforeEach(() => {
      localStorage.clear();
      const layout = vi.fn<TvApi['layout']>().mockRejectedValue(new Error('offline'));
      TestBed.configureTestingModule({ providers: [{ provide: TvApi, useValue: { layout } }] });
      TestBed.inject(SessionState).setUser({
        id: '1',
        email: 'a@example.com',
        displayName: 'A',
        role: 'owner',
      });
      selection = TestBed.inject(TvSelection);
      prefs = TestBed.inject(TvPrefs);
    });
    afterEach(() => localStorage.clear());

    it('have the name of the one of the phone, with no number for the other', () => {
      selection.setTvs([{ ...PC, name: 'Samsung do PC' }, PHONE]);
      expect(selection.selected()?.id).toBe('pc');
      expect(prefs.title()).toBe('Sala');
      selection.setTvs([PC, PHONE]);
      selection.select('celular');
      expect(prefs.title()).toBe('Sala');
    });

    it('are not two TVs to choose from, and both stay in the list', () => {
      selection.setTvs([PC, PHONE]);
      expect(selection.multiple()).toBe(false);
      expect(selection.tvs()).toHaveLength(2);
      selection.setTvs([PC, PHONE, QUARTO]);
      expect(selection.multiple()).toBe(true);
    });
  });
});
