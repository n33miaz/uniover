/** The modules that a family can use, in the order of the screens. One that is not here is never named. */
const MODULES: readonly (readonly [permission: string, name: string])[] = [
  ['module:tv', $localize`:@@family.module.tv:TVs`],
  ['module:pc', $localize`:@@family.module.pc:PCs`],
  ['module:climate', $localize`:@@family.module.climate:Ar`],
  ['module:vacuum', $localize`:@@family.module.vacuum:Aspirador`],
  ['module:shopping', $localize`:@@family.module.shopping:Compras`],
];

export const FAMILY_MODULES = MODULES.map(([permission]) => permission);

export function listOf(names: readonly string[]): string {
  return new Intl.ListFormat('pt-BR').format(names);
}

/** The name of a module (`module:tv`); empty when a family does not use it. */
export function moduleName(module: string): string {
  return MODULES.find(([permission]) => permission === module)?.[1] ?? '';
}

/** The first letter of a name, for the round picture of a person. */
export function initialOf(name: string): string {
  return [...name.trim()].at(0)?.toLocaleUpperCase('pt-BR') ?? '';
}

/** The link of an invite: the secret goes in the fragment, that the browser never sends to anybody. */
export function familyLink(secret: string): string {
  return `${location.origin}/convite?m=familia#${secret}`;
}
