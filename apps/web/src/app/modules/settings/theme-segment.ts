import { Component, computed, inject } from '@angular/core';
import { AppearanceService, ThemePreference } from '../../core/session/appearance.service';
import { SlideSwitch } from '../../shared/ui/slide-switch';

interface ThemeChoice {
  readonly value: ThemePreference;
  readonly label: string;
}

/**
 * Seletor de tema em três opções lado a lado (Claro, Escuro, Automático), para trocar na hora sem abrir outra tela. Usa
 * a preferência do `AppearanceService`, que guarda a escolha só neste aparelho.
 */
@Component({
  selector: 'app-theme-segment',
  imports: [SlideSwitch],
  template: `
    <fieldset
      [appSlideSwitch]="selected()"
      [slideCount]="choices.length"
      (slidePicked)="choose(choices[$event].value)"
    >
      <legend class="ui-visually-hidden" i18n="@@settings.quick-theme.legend">Tema</legend>
      @for (choice of choices; track choice.value) {
        <label class="option">
          <input
            type="radio"
            name="settings-theme"
            [value]="choice.value"
            [checked]="preference() === choice.value"
            (change)="choose(choice.value)"
          />
          <span class="option-label">{{ choice.label }}</span>
        </label>
      }
    </fieldset>
  `,
  styleUrl: '../../shared/ui/slide-switch.css',
  styles: `
    :host {
      display: block;
    }
    .option {
      position: relative;
      display: grid;
      place-items: center;
      min-height: var(--tap);
      padding: 0 var(--space-2);
      border-radius: var(--radius-pill);
      color: var(--a-ink2);
      font-weight: 650;
      cursor: pointer;
      transition: color var(--dur-fast) linear;
    }
    .option-label {
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    /* O botão de opção de verdade cobre a opção inteira, invisível: o toque cai nele. */
    .option input {
      position: absolute;
      inset: 0;
      width: 100%;
      height: 100%;
      margin: 0;
      opacity: 0;
      cursor: pointer;
    }
    .option:has(input:checked) {
      color: var(--a-accent-ink, var(--a-ink));
    }
    .option:has(input:focus-visible) {
      outline: 3px solid var(--a-accent);
      outline-offset: 2px;
    }
    @media (hover: hover) {
      .option:not(:has(input:checked)):hover {
        color: var(--a-ink);
      }
    }
    @media (prefers-reduced-motion: reduce) {
      .option {
        transition: none;
      }
    }
  `,
})
export class ThemeSegment {
  private readonly appearance = inject(AppearanceService);

  protected readonly preference = this.appearance.preference;

  protected readonly choices: readonly ThemeChoice[] = [
    { value: 'light', label: $localize`:@@settings.theme.light:Claro` },
    { value: 'dark', label: $localize`:@@settings.theme.dark:Escuro` },
    { value: 'auto', label: $localize`:@@settings.theme.auto:Automático` },
  ];

  protected readonly selected = computed(() =>
    this.choices.findIndex((choice) => choice.value === this.preference()),
  );

  protected choose(value: ThemePreference): void {
    this.appearance.set(value);
  }
}
