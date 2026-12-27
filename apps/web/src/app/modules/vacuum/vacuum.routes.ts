import { Routes } from '@angular/router';

// The empty `title` leaves the header to the page, as in the TV and the PC.
export const VACUUM_ROUTES: Routes = [
  {
    path: '',
    loadComponent: () => import('./vacuum.page').then((m) => m.VacuumPage),
    data: { title: '' },
  },
];
