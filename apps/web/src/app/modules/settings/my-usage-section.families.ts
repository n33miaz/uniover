import { Component, input } from '@angular/core';
import { UsageWeek } from '../../shared/usage/usage-week';
import type { MyUsage } from './people-api';

/** O que cada família vê da própria pessoa: quem vê e os mesmos números, da mesma leitura. */
@Component({
  selector: 'app-my-family-usage',
  imports: [UsageWeek],
  template: `
    @for (family of families(); track family.id) {
      <section [attr.aria-labelledby]="'usage-family-' + family.id">
        <h3 [id]="'usage-family-' + family.id">{{ family.name }}</h3>
        <app-usage-week [usage]="family.usage" [key]="family.id" />
        <p class="hint" i18n="@@settings.my-usage.family-sees">
          {{ family.holderName }} vê este tempo e o que você fez nas coisas dessa família.
        </p>
      </section>
    }
  `,
  styles: `
    :host,
    section {
      display: flex;
      flex-direction: column;
      gap: var(--space-4);
    }
    section {
      gap: var(--space-3);
      padding-top: var(--space-4);
      border-top: 1px solid var(--a-line);
    }
    h3,
    .hint {
      margin: 0;
      overflow-wrap: anywhere;
    }
    h3 {
      font-size: var(--fs-body);
    }
    .hint {
      color: var(--a-ink2);
      font-size: var(--fs-small);
    }
  `,
})
export class MyFamilyUsage {
  readonly families = input.required<MyUsage['families']>();
}
