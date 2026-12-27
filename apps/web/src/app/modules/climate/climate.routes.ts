import { Routes } from '@angular/router';

// The empty `title` leaves the header to the page, as in the TV and the PC.
export const CLIMATE_ROUTES: Routes = [
  {
    path: '',
    loadComponent: () => import('./climate.page').then((m) => m.ClimatePage),
    data: { title: '' },
  },
];
