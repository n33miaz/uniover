import { Routes } from '@angular/router';
import type { ShellBack } from '../../core/layout/route-data';

const FAMILY_BACK: ShellBack = {
  link: '/familia',
  label: $localize`:@@family.back-label:Voltar à Família`,
};

const personPage = () => import('./family-person.page').then((m) => m.FamilyPersonPage);

export const FAMILY_ROUTES: Routes = [
  {
    path: '',
    pathMatch: 'full',
    loadComponent: () => import('./family.page').then((m) => m.FamilyPage),
  },
  {
    path: 'convidar',
    data: { mode: 'invite', title: $localize`:@@family.invite:Convidar`, back: FAMILY_BACK },
    loadComponent: personPage,
  },
  {
    path: 'mudar',
    data: { mode: 'family', title: $localize`:@@family.uses:A Família Usa`, back: FAMILY_BACK },
    loadComponent: personPage,
  },
  {
    path: 'pessoa/:id',
    data: { mode: 'person', title: $localize`:@@family.person:Pessoa`, back: FAMILY_BACK },
    loadComponent: personPage,
  },
];
