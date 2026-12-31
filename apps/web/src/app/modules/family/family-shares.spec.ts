import type { Kind, Offer, Share } from './family-api';
import {
  firstShares,
  givable,
  offersOf,
  onlyForPerson,
  optionsOf,
  rowsOf,
  sameShares,
  shareOf,
  sharesText,
  usedBy,
  withModule,
  withOption,
  withThing,
} from './family-shares';

const tv: Offer = {
  module: 'module:tv',
  scopes: ['control', 'power'],
  things: [
    { id: 'living-tv', name: 'TV da Sala' },
    { id: 'bedroom-tv', name: 'TV do Quarto' },
  ],
};
const pc: Offer = {
  module: 'module:pc',
  scopes: ['control', 'screen', 'power', 'files'],
  things: [{ id: 'desk-pc', name: 'Mesa' }],
};
const air: Offer = {
  module: 'module:climate',
  scopes: ['use'],
  things: [{ id: 'living-air', name: 'Ar da Sala' }],
};
const shopping: Offer = {
  module: 'module:shopping',
  scopes: ['use'],
  things: [{ id: 'shopping-list', name: 'Lista de Compras' }],
};
const all = [shopping, air, pc, tv];
const share = (module: string, itemId: string | null, scopes: string[]): Share => ({
  module,
  itemId,
  scopes,
});

describe('family share helpers', () => {
  it('selects rows for one module', () => {
    const shares = [share(tv.module, null, ['control']), share(air.module, null, ['use'])];
    expect(rowsOf(shares, tv.module)).toEqual([shares[0]]);
    expect(rowsOf(shares, 'module:missing')).toEqual([]);
  });

  it('orders known offers and filters modules with no things', () => {
    const empty: Offer = { ...air, things: [] };
    const unknown: Offer = { ...air, module: 'module:unknown' };
    expect(offersOf([shopping, empty, unknown, pc, tv])).toEqual([tv, pc, shopping]);
  });

  it('starts with every non-PC offer', () => {
    expect(firstShares([tv, pc, air, shopping])).toEqual([
      share(tv.module, null, tv.scopes),
      share(air.module, null, air.scopes),
      share(shopping.module, null, shopping.scopes),
    ]);
  });

  it('keeps only shares that still have an offer, a scope, and an item when item-scoped', () => {
    const shares = [
      share(tv.module, null, ['control']),
      share(tv.module, 'living-tv', ['power']),
      share(tv.module, 'gone-tv', ['power']),
      share(tv.module, null, []),
      share('module:unknown', null, ['use']),
    ];
    expect(givable(shares, [tv])).toEqual(shares.slice(0, 2));
  });

  it('turns a whole module on and off, with PC control as its default scope', () => {
    const existing = [share(tv.module, 'living-tv', ['control']), share(air.module, null, ['use'])];
    expect(withModule(existing, tv, true)).toEqual([
      share(air.module, null, ['use']),
      share(tv.module, null, tv.scopes),
    ]);
    expect(withModule(existing, tv, false)).toEqual([share(air.module, null, ['use'])]);
    expect(withModule([], pc, true)).toEqual([share(pc.module, null, ['control'])]);
  });

  it('finds an offer item, makes shopping whole, and scopes other modules to an item', () => {
    expect(shareOf(all, tv.module, 'living-tv')).toEqual(share(tv.module, 'living-tv', tv.scopes));
    expect(shareOf(all, shopping.module, 'shopping-list')).toEqual(
      share(shopping.module, null, shopping.scopes),
    );
    expect(shareOf(all, 'module:missing', 'x')).toBeNull();
    expect(shareOf(all, tv.module, 'missing')).toBeNull();
    expect(shareOf(all, null, null)).toBeNull();
  });

  it('splits a whole module into individual things and toggles one thing', () => {
    const whole = [share(tv.module, null, ['control']), share(air.module, null, ['use'])];
    expect(withThing(whole, tv, 'living-tv', false)).toEqual([
      share(air.module, null, ['use']),
      share(tv.module, 'bedroom-tv', ['control']),
    ]);
    expect(withThing(whole, tv, 'living-tv', true)).toEqual([
      share(air.module, null, ['use']),
      share(tv.module, 'bedroom-tv', ['control']),
      share(tv.module, 'living-tv', ['control']),
    ]);
    expect(withThing([share(tv.module, 'bedroom-tv', ['power'])], tv, 'living-tv', true)).toEqual([
      share(tv.module, 'bedroom-tv', ['power']),
      share(tv.module, 'living-tv', ['power']),
    ]);
  });

  it('offers only PC screen and power options', () => {
    expect(optionsOf(pc)).toEqual(['screen', 'power']);
    expect(optionsOf(tv)).toEqual([]);
  });

  it('toggles an option only for its module and offered scopes', () => {
    const shares = [
      share(pc.module, null, ['control', 'screen']),
      share(tv.module, null, ['control']),
    ];
    expect(withOption(shares, pc, 'power', true)).toEqual([
      share(pc.module, null, ['control', 'screen', 'power']),
      shares[1],
    ]);
    expect(withOption(shares, pc, 'screen', false)).toEqual([
      share(pc.module, null, ['control']),
      shares[1],
    ]);
  });

  it('compares shares without depending on row or scope order', () => {
    expect(
      sameShares(
        [share(tv.module, 'living-tv', ['control', 'power']), share(air.module, null, ['use'])],
        [share(air.module, null, ['use']), share(tv.module, 'living-tv', ['power', 'control'])],
      ),
    ).toBe(true);
    expect(sameShares([share(tv.module, null, ['control'])], [])).toBe(false);
  });

  it.each<Kind>(['guest', 'family'])(
    '%s uses the right overrides and filters family empty scopes',
    (kind) => {
      const own = [share(tv.module, 'living-tv', ['control']), share(air.module, null, [])];
      const family = [
        share(tv.module, null, ['control', 'power']),
        share(pc.module, null, ['control']),
      ];
      expect(usedBy(kind, own, family)).toEqual(kind === 'guest' ? own : [family[1], own[0]]);
    },
  );

  it('stores only differences, including empty-scope module tombstones', () => {
    const family = [share(tv.module, null, ['control']), share(air.module, null, ['use'])];
    const wanted = [share(tv.module, null, ['control']), share(pc.module, null, ['control'])];
    expect(onlyForPerson(wanted, family)).toEqual([
      share(pc.module, null, ['control']),
      share(air.module, null, []),
    ]);
    expect(onlyForPerson(family, family)).toEqual([]);
  });

  it('writes the empty fallback, whole module names, and selected thing names', () => {
    expect(sharesText([], all)).toBe('Nada por enquanto');
    expect(
      sharesText([share(tv.module, null, ['control']), share(shopping.module, null, ['use'])], all),
    ).toBe('TVs e Compras');
    expect(sharesText([share(tv.module, 'bedroom-tv', ['control'])], all)).toBe('TV do Quarto');
    expect(sharesText([share('module:unknown', null, ['use'])], all)).toBe('Nada por enquanto');
  });
});
