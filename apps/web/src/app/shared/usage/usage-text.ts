/** A time in hours and minutes: "45 min", "1 h", "1 h 30 min". */
export function durationText(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours === 0) return $localize`:@@settings.time.minutes:${rest}:minutes: min`;
  if (rest === 0) return $localize`:@@settings.time.hours:${hours}:hours: h`;
  return $localize`:@@settings.time.hours-minutes:${hours}:hours: h ${rest}:minutes: min`;
}

/** The short name of a module that has a time of use. */
export function timedModuleName(module: string): string {
  return module === 'module:tv'
    ? $localize`:@@settings.time.module.tv:TV`
    : $localize`:@@settings.time.module.pc:PC`;
}

/** A day of the API ("2026-12-07"), without the time zone of the device pushing it to the one beside it. */
export const dateOf = (day: string) => new Date(`${day}T12:00:00`);
