import { FAMILY_MODULES, listOf, moduleName } from './family-words';
import type { Kind, Offer, Share } from './family-api';

const PC = 'module:pc';
const LIST = 'module:shopping';
/** What a PC always allows. The rest is asked one by one. */
const CONTROL = 'control';

export const rowsOf = (shares: readonly Share[], module: string) =>
  shares.filter((share) => share.module === module);

const without = (shares: readonly Share[], module: string) =>
  shares.filter((share) => share.module !== module);

const everything = ({ module, scopes }: Offer): Share => ({
  module,
  itemId: null,
  scopes: module === PC ? [CONTROL] : scopes,
});

/** What the screen offers, in its order: only modules it knows, with something in them. */
export function offersOf(all: readonly Offer[]): Offer[] {
  return FAMILY_MODULES.flatMap((module) =>
    all.filter((offer) => offer.module === module && offer.things.length > 0),
  );
}

/** The first time: everything of the holder, except the PCs. */
export function firstShares(offers: readonly Offer[]): Share[] {
  return offers.filter(({ module }) => module !== PC).map(everything);
}

/** Without what the holder can no longer give: the API would refuse the whole list because of it. */
export function givable(shares: readonly Share[], all: readonly Offer[]): Share[] {
  return shares.filter(({ module, itemId, scopes }) => {
    const offer = all.find((item) => item.module === module);
    return offer && scopes.length > 0 && (!itemId || offer.things.some(({ id }) => id === itemId));
  });
}

export function withModule(shares: readonly Share[], offer: Offer, on: boolean): Share[] {
  return [...without(shares, offer.module), ...(on ? [everything(offer)] : [])];
}

/** One thing of what can be given, as a choice; `null` when there is no such thing to give. */
export function shareOf(offers: readonly Offer[], module: string | null, id: string | null) {
  const offer = offers.find((item) => item.module === module);
  if (!offer?.things.some((thing) => thing.id === id)) return null;
  // The list is one: it is always given whole.
  return module === LIST ? everything(offer) : { ...everything(offer), itemId: id };
}

/** Taking one thing from everything leaves the others, one by one. */
export function withThing(shares: readonly Share[], offer: Offer, id: string, on: boolean) {
  const rows = rowsOf(shares, offer.module);
  const all = rows.find((row) => row.itemId === null);
  const base = rows[0] ?? everything(offer);
  const singles = all ? offer.things.map((thing) => ({ ...all, itemId: thing.id })) : rows;
  const next = singles.filter((row) => row.itemId !== id);
  return [
    ...without(shares, offer.module),
    ...next,
    ...(on ? [{ ...base, itemId: id }] : []),
  ] satisfies Share[];
}

/** What else a PC can allow, when the holder can give it. */
export const optionsOf = (offer: Offer) =>
  offer.module === PC
    ? offer.scopes.filter((scope) => scope === 'screen' || scope === 'power')
    : [];

export function withOption(shares: readonly Share[], offer: Offer, scope: string, on: boolean) {
  return shares.map((share) =>
    share.module === offer.module
      ? {
          ...share,
          scopes: offer.scopes.filter((s) => (s === scope ? on : share.scopes.includes(s))),
        }
      : share,
  );
}

const key = (shares: readonly Share[]) =>
  JSON.stringify(shares.map((s) => [s.module, s.itemId, [...s.scopes].sort()].join()).sort());

export const sameShares = (a: readonly Share[], b: readonly Share[]) => key(a) === key(b);

/** What a person uses: in each module, their own rows take the place of the ones of the family. */
export function usedBy(kind: Kind, own: readonly Share[], family: readonly Share[]): Share[] {
  if (kind === 'guest') return [...own];
  return [...family.filter(({ module }) => rowsOf(own, module).length === 0), ...own].filter(
    ({ scopes }) => scopes.length > 0,
  );
}

/** The rows of one person of the family: only the modules that differ. No scopes: nothing of that module. */
export function onlyForPerson(wanted: readonly Share[], family: readonly Share[]): Share[] {
  return FAMILY_MODULES.flatMap((module) => {
    const mine = rowsOf(wanted, module);
    if (sameShares(mine, rowsOf(family, module))) return [];
    return mine.length > 0 ? mine : [{ module, itemId: null, scopes: [] }];
  });
}

/** "TVs, Ar e Compras", or the names when only some things were chosen. */
export function sharesText(shares: readonly Share[], all: readonly Offer[]): string {
  const names = FAMILY_MODULES.flatMap((module) => {
    const rows = rowsOf(shares, module);
    const things = all.find((offer) => offer.module === module)?.things ?? [];
    if (rows.length === 0) return [];
    if (rows.some(({ itemId }) => itemId === null)) return [moduleName(module)];
    const chosen = things.filter(({ id }) => rows.some((row) => row.itemId === id));
    return chosen.length > 0 ? chosen.map(({ name }) => name) : [moduleName(module)];
  });
  return names.length > 0 ? listOf(names) : $localize`:@@family.nothing:Nada por enquanto`;
}
