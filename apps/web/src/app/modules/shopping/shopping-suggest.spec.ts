import { applyChanges, emptySnapshot, type Snapshot } from './shopping-model';
import { suggestNames } from './shopping-suggest';

function group(...names: string[]): Snapshot {
  return applyChanges(
    emptySnapshot(),
    names.map((name, i) => ({
      sequence: i + 1,
      entityType: 'product',
      entityId: `p${i}`,
      payload: { name, section: '', deleted: false },
    })),
  );
}

describe('suggestNames', () => {
  it('puts what the group already has first, then the common names, starts before middles', () => {
    const names = suggestNames(group('Leite Ninho', 'Creme de leite'), 'lei');
    expect(names[0]).toBe('Leite Ninho');
    expect(names).toContain('Leite');
    expect(names).toContain('Leite condensado');
    expect(names.indexOf('Creme de leite')).toBeGreaterThan(names.indexOf('Leite'));
  });

  it('ignores accents, case, the typed price and the exact name already typed', () => {
    expect(suggestNames(group(), 'ACU')).toContain('Açúcar');
    expect(suggestNames(group(), 'arroz 5,49')).not.toContain('Arroz');
    expect(suggestNames(group(), 'arr 5,49')).toContain('Arroz');
  });

  it('waits for two letters and keeps at most the limit', () => {
    expect(suggestNames(group(), 'a')).toEqual([]);
    expect(suggestNames(group(), 'pa', 3)).toHaveLength(3);
  });

  it('does not repeat a name the group has that is also a common one', () => {
    const names = suggestNames(group('leite'), 'lei');
    expect(names.filter((name) => name.toLowerCase() === 'leite')).toHaveLength(1);
  });

  it('suggests nothing for blank text, a bare price or one letter beside a price', () => {
    for (const text of ['', '   ', '12,50', 'R$ 5,00', ' a 3 ']) {
      expect(suggestNames(group('Arroz'), text)).toEqual([]);
    }
  });

  it('collapses extra spaces in the typed text', () => {
    expect(suggestNames(group(), '  creme    de  ')).toEqual(['Creme de leite', 'Creme dental']);
  });

  it('leaves out a deleted product but keeps the common name it shadowed', () => {
    const snapshot = applyChanges(group('Leite Ninho', 'leite'), [
      {
        sequence: 3,
        entityType: 'product',
        entityId: 'p0',
        payload: { name: 'Leite Ninho', section: '', deleted: true },
      },
      {
        sequence: 4,
        entityType: 'product',
        entityId: 'p1',
        payload: { name: 'leite', section: '', deleted: true },
      },
    ]);
    const names = suggestNames(snapshot, 'lei');
    expect(names).not.toContain('Leite Ninho');
    expect(names).not.toContain('leite');
    expect(names).toContain('Leite');
  });

  it('does not suggest the typed name even when only accents or case differ', () => {
    expect(suggestNames(group('AÇÚCAR'), 'acucar')).toEqual([]);
  });

  it('keeps the first spelling of names that differ only by accents, case or spaces', () => {
    const names = suggestNames(group('Pão  Integral', 'pao integral', 'PÃO INTEGRAL'), 'integ');
    expect(names).toEqual(['Pão  Integral']);
  });

  it('puts the group names before common ones when both match a later word', () => {
    const names = suggestNames(group('Vitamina com leite'), 'lei');
    expect(names.indexOf('Vitamina com leite')).toBeGreaterThan(names.indexOf('Leite condensado'));
    expect(names.indexOf('Vitamina com leite')).toBeLessThan(names.indexOf('Creme de leite'));
  });

  it('orders equal matches alphabetically, accents included', () => {
    const names = suggestNames(group('Kit zebra', 'Kit bola', 'Kit árvore'), 'kit');
    expect(names).toEqual(['Kit árvore', 'Kit bola', 'Kit zebra']);
  });

  it('keeps six names by default and none with a zero limit', () => {
    expect(suggestNames(group(), 'de')).toHaveLength(6);
    expect(suggestNames(group(), 'de', 0)).toEqual([]);
  });
});
