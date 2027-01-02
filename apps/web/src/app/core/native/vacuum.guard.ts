import { DOCUMENT, inject } from '@angular/core';
import { CanMatchFn, Router } from '@angular/router';
import { VacuumAvailability } from '../modules/vacuum-availability';
import { readUniOverVacuum } from './native-plugins';

/**
 * The app reaches a robot vacuum by itself. Elsewhere (a browser, an iPhone, an older app) the account needs a robot that
 * a PC may command, or the address goes to Início.
 */
export const vacuumGuard: CanMatchFn = async () => {
  const win = inject(DOCUMENT).defaultView;
  if (win !== null && readUniOverVacuum(win) !== null) return true;
  // The injection context ends at the first await.
  const byPc = inject(VacuumAvailability);
  const router = inject(Router);
  await byPc.ask();
  return byPc.available() || router.createUrlTree(['/']);
};
