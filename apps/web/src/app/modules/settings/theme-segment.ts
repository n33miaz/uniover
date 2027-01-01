import { Component, DestroyRef, computed, inject, signal } from '@angular/core';
import { AppearanceService, ThemePreference } from '../../core/session/appearance.service';
import { SlideSwitch } from '../../shared/ui/slide-switch';

interface ThemeChoice {
  readonly value: ThemePreference;
  readonly label: string;
}

/** O nome do esmaecer da luz compartilhada (`styles.css`, "Border sweep"): o último a terminar. */
const SWEEP_OUT = 'ring-sweep-out';

/**
 * O tema em três opções lado a lado (Claro, Escuro, Automático), cada uma com o seu desenho, num cartão com a moldura da
 * tela do PC. É o mesmo no alto de Configurações e em Aparência. Usa a preferência do `AppearanceService`, que guarda a
 * escolha só neste aparelho; cada escolha dá uma volta de luz na borda.
 */
@Component({
  selector: 'app-theme-segment',
  imports: [SlideSwitch],
  template: `
    <fieldset
      class="themes"
      [appSlideSwitch]="selected()"
      [slideCount]="choices.length"
      (slidePicked)="choose(choices[$event].value)"
    >
      <legend class="ui-visually-hidden" i18n="@@settings.quick-theme.legend">Tema</legend>
      @for (choice of choices; track choice.value) {
        <label class="theme">
          <input
            type="radio"
            name="settings-theme"
            [value]="choice.value"
            [checked]="preference() === choice.value"
            (change)="choose(choice.value)"
          />
          <span [class]="'preview ' + choice.value" aria-hidden="true"></span>
          <span class="theme-label">{{ choice.label }}</span>
        </label>
      }
      <span class="edge" aria-hidden="true"
        ><span class="ui-sweep" [class.sweep]="sweeping()" (animationend)="lapEnd($event)"></span
      ></span>
    </fieldset>
  `,
  styleUrls: ['../../shared/ui/slide-switch.css', './theme-segment.css'],
})
export class ThemeSegment {
  private readonly appearance = inject(AppearanceService);

  protected readonly preference = this.appearance.preference;
  protected readonly sweeping = signal(false);
  private frame = 0;

  protected readonly choices: readonly ThemeChoice[] = [
    { value: 'light', label: $localize`:@@settings.theme.light:Claro` },
    { value: 'dark', label: $localize`:@@settings.theme.dark:Escuro` },
    { value: 'auto', label: $localize`:@@settings.theme.auto:Automático` },
  ];

  protected readonly selected = computed(() =>
    this.choices.findIndex((choice) => choice.value === this.preference()),
  );

  constructor() {
    inject(DestroyRef).onDestroy(() => cancelAnimationFrame(this.frame));
  }

  protected choose(value: ThemePreference): void {
    this.appearance.choose(value);
    // Tirar a classe num quadro e pôr no seguinte recomeça a volta.
    this.sweeping.set(false);
    cancelAnimationFrame(this.frame);
    this.frame = requestAnimationFrame(() => this.sweeping.set(true));
  }

  protected lapEnd(event: AnimationEvent): void {
    if (event.animationName.endsWith(SWEEP_OUT)) this.sweeping.set(false);
  }
}
