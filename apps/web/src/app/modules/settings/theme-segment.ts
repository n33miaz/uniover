import { Component, Injectable, computed, inject, signal } from '@angular/core';
import { AppearanceService, ThemePreference } from '../../core/session/appearance.service';
import { SlideSwitch } from '../../shared/ui/slide-switch';

interface ThemeChoice {
  readonly value: ThemePreference;
  readonly label: string;
}

/** O nome do esmaecer da luz compartilhada (`styles.css`, "Border sweep"): o último a terminar. */
const SWEEP_OUT = 'ring-sweep-out';

/** A luz dá a volta só na primeira escolha da visita; a memória dura até o app ser carregado de novo. */
@Injectable({ providedIn: 'root' })
class ThemeLight {
  played = false;
}

/**
 * O tema em três opções lado a lado (Claro, Escuro, Automático), cada uma com o seu desenho, num cartão com a moldura da
 * tela do PC. É o mesmo no alto de Configurações e em Aparência. Usa a preferência do `AppearanceService`, que guarda a
 * escolha só neste aparelho; a primeira escolha da visita dá uma volta de luz na borda.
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
  private readonly light = inject(ThemeLight);

  protected readonly preference = this.appearance.preference;
  protected readonly sweeping = signal(false);

  protected readonly choices: readonly ThemeChoice[] = [
    { value: 'light', label: $localize`:@@settings.theme.light:Claro` },
    { value: 'dark', label: $localize`:@@settings.theme.dark:Escuro` },
    { value: 'auto', label: $localize`:@@settings.theme.auto:Automático` },
  ];

  protected readonly selected = computed(() =>
    this.choices.findIndex((choice) => choice.value === this.preference()),
  );

  protected choose(value: ThemePreference): void {
    this.appearance.choose(value);
    if (this.light.played) return;
    this.light.played = true;
    this.sweeping.set(true);
  }

  protected lapEnd(event: AnimationEvent): void {
    if (event.animationName.endsWith(SWEEP_OUT)) this.sweeping.set(false);
  }
}
