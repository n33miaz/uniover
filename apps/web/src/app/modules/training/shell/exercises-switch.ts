import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { type SectionLink, SectionSwitch } from './section-switch';

/**
 * Seletor "Catálogo | Rotinas" do topo da aba Exercícios. São duas telas (rotas), então é navegação: dois links, com
 * `aria-current` no que está aberto.
 */
@Component({
  selector: 'app-exercises-switch',
  imports: [SectionSwitch],
  template: `
    <app-section-switch
      [links]="links"
      [current]="current() === 'routines' ? 1 : 0"
      [label]="label"
    />
  `,
  styles: `
    :host {
      display: block;
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ExercisesSwitch {
  readonly current = input.required<'catalog' | 'routines'>();

  protected readonly label = $localize`:@@training.switch.label:Catálogo ou rotinas`;
  protected readonly links: readonly SectionLink[] = [
    { link: '/treino/exercicios', label: $localize`:@@training.switch.catalog:Catálogo` },
    { link: '/treino/rotinas', label: $localize`:@@training.switch.routines:Rotinas` },
  ];
}
