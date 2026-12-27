import { Routes } from '@angular/router';

export const CLIMATE_ROUTES: Routes = [
  { path: '', loadComponent: () => import('./climate.page').then((m) => m.ClimatePage) },
];
