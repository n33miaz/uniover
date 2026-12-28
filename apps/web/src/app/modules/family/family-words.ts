/** The modules that a family can use, in the order of the screens. One that is not here is never named. */
const MODULES: readonly (readonly [permission: string, name: string])[] = [
  ['module:tv', $localize`:@@family.module.tv:TVs`],
  ['module:pc', $localize`:@@family.module.pc:PCs`],
  ['module:climate', $localize`:@@family.module.climate:Ar`],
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

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const WEEKDAY = new Intl.DateTimeFormat('pt-BR', { weekday: 'long' });

/** "Até domingo, 23h59", or that it is over. */
export function untilText(until: string, now: Date): string {
  const end = new Date(until);
  if (end <= now) return $localize`:@@family.over:O acesso acabou`;
  // The end is the first instant without the access: midnight is the last minute of the day before.
  const midnight = end.getHours() === 0 && end.getMinutes() === 0;
  const last = midnight ? new Date(end.getTime() - MINUTE) : end;
  const minutes = last.getMinutes();
  const hour = `${last.getHours()}h${minutes ? String(minutes).padStart(2, '0') : ''}`;
  const startOf = (date: Date) => new Date(date).setHours(0, 0, 0, 0);
  const days = Math.round((startOf(last) - startOf(now)) / DAY);
  const date = new Intl.DateTimeFormat('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    // A day of the other year is only in doubt when it is almost a year away.
    ...(days < 330 ? {} : { year: 'numeric' }),
  }).format(last);
  const day =
    days === 0
      ? $localize`:@@family.today:hoje`
      : days === 1
        ? $localize`:@@family.tomorrow:amanhã`
        : days > 1 && days < 7
          ? WEEKDAY.format(last).replace('-feira', '')
          : date;
  return $localize`:@@family.until:Até ${day}:day:, ${hour}:hour:`;
}

/** The link of an invite: the secret goes in the fragment, that the browser never sends to anybody. */
export function familyLink(secret: string): string {
  return `${location.origin}/convite?m=familia#${secret}`;
}
