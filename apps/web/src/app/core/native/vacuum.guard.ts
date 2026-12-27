import { DOCUMENT, inject } from '@angular/core';
import { CanMatchFn, Router } from '@angular/router';
import { readUniOverVacuum } from './native-plugins';

/** Only the app reaches a robot vacuum: in a browser, on an iPhone and in an older app the address goes to Início. */
export const vacuumGuard: CanMatchFn = () => {
  const win = inject(DOCUMENT).defaultView;
  return (win !== null && readUniOverVacuum(win) !== null) || inject(Router).createUrlTree(['/']);
};
