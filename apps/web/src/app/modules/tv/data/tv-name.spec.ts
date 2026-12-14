import { makeTv } from '../tv-test-kit';
import { tvHardware, tvShortName, tvTitle } from './tv-name';
import { TvSummary } from './tv-types';

describe('tv names', () => {
  const tcl = (id: string, extra: Partial<TvSummary> = {}): TvSummary =>
    makeTv(id, {
      name: 'TCL',
      brand: 'TCL',
      model: 'S65A',
      standardName: 'TCL',
      nickname: null,
      ...extra,
    });

  it('shows the brand of a paired TV and no nickname', () => {
    const tv = tcl('a');
    expect(tvShortName(tv, [tv])).toBe('TCL');
    expect(tvTitle(tv, [tv])).toBe('TCL');
  });

  it('shows the nickname instead of the brand when one is set', () => {
    const tv = tcl('a', { nickname: 'Quarto', name: 'Quarto' });
    expect(tvShortName(tv, [tv, tcl('b', { standardName: 'TCL 2' })])).toBe('Quarto');
  });

  it('adds the model only while another available TV without a nickname shares the brand', () => {
    const first = tcl('a', { model: 'S65A' });
    const second = tcl('b', { model: 'C645', standardName: 'TCL 2' });
    expect(tvShortName(first, [first, second])).toBe('TCL · S65A');
    expect(tvShortName(first, [first, { ...second, online: false }])).toBe('TCL');
    expect(tvShortName(first, [first, { ...second, nickname: 'Quarto' }])).toBe('TCL');
  });

  it('counts a TV the PC reached as available even when its screen is off', () => {
    const first = tcl('a', { model: 'S65A' });
    const second = tcl('b', {
      model: 'C645',
      standardName: 'TCL 2',
      online: false,
      link: 'tv_off',
    });
    expect(tvShortName(first, [first, second])).toBe('TCL · S65A');
  });

  it('falls back to the standard name when the model does not tell two TVs apart', () => {
    const first = tcl('a');
    const second = tcl('b', { standardName: 'TCL 2' });
    expect(tvShortName(first, [first, second])).toBe('TCL');
    expect(tvShortName(second, [first, second])).toBe('TCL 2');
  });

  it('disambiguates brands with different casing and preserves the displayed spelling', () => {
    const first = tcl('a');
    const second = tcl('b', { brand: ' tcl ', model: ' C645 ', standardName: 'TCL 2' });
    expect(tvShortName(first, [first, second])).toBe('TCL · S65A');
    expect(tvTitle(second, [first, second])).toBe('tcl · C645');
  });

  it('uses the standard name when models differ only in casing and whitespace', () => {
    const first = tcl('a');
    const second = tcl('b', { model: ' s65a ', standardName: 'TCL 2' });
    expect(tvShortName(second, [first, second])).toBe('TCL 2');
  });

  it('numbers available TVs that resolve to the same name, by id', () => {
    const plain = (id: string): TvSummary =>
      makeTv(id, { name: 'TV', standardName: 'TV', nickname: null });
    const [a, b, c] = [plain('a'), plain('b'), plain('c')];
    const all = [c, a, b];
    expect(tvShortName(a, all)).toBe('TV');
    expect(tvShortName(b, all)).toBe('TV 2');
    expect(tvShortName(c, all)).toBe('TV 3');
    expect(tvTitle(b, all)).toBe('TV 2');
    expect(tvShortName(a, [a, { ...b, online: false }])).toBe('TV');
  });

  it('does not reuse a standard name already taken by another TV', () => {
    const first = tcl('a');
    const second = tcl('b', { standardName: 'TCL 2' });
    const third = tcl('c');
    const all = [first, second, third];
    expect(tvShortName(first, all)).toBe('TCL');
    expect(tvShortName(second, all)).toBe('TCL 2');
    expect(tvShortName(third, all)).toBe('TCL 3');
  });

  it('keeps the free name of a TV that has not identified itself yet', () => {
    const tv = makeTv('a', { name: 'TV', standardName: 'TV', nickname: null });
    expect(tvShortName(tv, [tv])).toBe('TV');
  });

  it('keeps the old title rule with an API that predates standard names', () => {
    const casa = makeTv('a', { name: 'Casa' });
    expect(tvTitle(casa, [casa])).toBe('');
    expect(tvTitle(casa, [casa, makeTv('b', { name: 'Quarto' })])).toBe('Casa');
    expect(tvTitle(null, [])).toBe('');
  });

  it('joins brand and model for the details line', () => {
    expect(tvHardware(tcl('a'))).toBe('TCL S65A');
    expect(tvHardware(makeTv('a', { brand: 'LG' }))).toBe('LG');
    expect(tvHardware(makeTv('a'))).toBe('');
  });
});
