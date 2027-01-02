import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  linkedSignal,
  output,
  signal,
} from '@angular/core';
import { ClimateEnergyStore, type ClimateUnitEnergy } from './climate-energy-store';
import { dateText, monthOf, priceOf, priceText } from './climate-energy-text';
import { ClimateSheet } from './climate-sheet';
import { ClimateSlide } from './climate-slide';

/**
 * The energy of one unit by month and day, with the cost when the person told the price of the kWh. A received unit has no
 * price: it is of the account that pays.
 */
@Component({
  selector: 'app-climate-energy-sheet',
  imports: [ClimateSheet, ClimateSlide],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <app-climate-sheet [heading]="heading()" (closed)="closed.emit()">
      <div class="energy">
        @if (own() && store.denied()) {
          <p class="ui-notice" i18n="@@climate.energy.denied">
            O token não tem a permissão de consumo. Crie outro token com ela para contar os próximos
            dias.
          </p>
          <button
            type="button"
            class="ui-btn"
            (click)="renewed.emit()"
            i18n="@@climate.other-token"
          >
            Usar Outro Token
          </button>
        }
        <app-climate-slide
          [label]="label"
          [options]="months"
          [value]="month()"
          (picked)="month.set($event === 'previous' ? 'previous' : 'current')"
        />
        <div class="total" [attr.aria-live]="'polite'">
          @if (shown().energy; as energy) {
            <p class="sum">
              <strong>{{ energy }} </strong>
              @if (shown().cost; as cost) {
                <strong class="cost">{{ cost }} </strong>
              }
            </p>
            @if (shown().cost) {
              <p class="quiet" i18n="@@climate.energy.estimate">
                Estimativa com o preço do kWh que você informou.
              </p>
            }
          } @else {
            <p class="quiet" i18n="@@climate.energy.empty">Nenhum dia contado neste período.</p>
          }
          @if (until(); as until) {
            <p class="quiet">{{ until }}</p>
          }
        </div>
        @if (own()) {
          <form class="ui-field" novalidate (submit)="$event.preventDefault(); save(field.value)">
            <label [for]="fieldId" i18n="@@climate.energy.price">Preço do kWh (R$)</label>
            <div class="price">
              <input
                #field
                class="ui-input"
                [attr.inputmode]="'decimal'"
                autocomplete="off"
                maxlength="7"
                placeholder="0,00"
                [id]="fieldId"
                [value]="typed()"
                [attr.aria-invalid]="error() ? 'true' : null"
                [attr.aria-describedby]="fieldId + '-hint'"
                (input)="typed.set(field.value); error.set(null)"
              />
              <button
                type="submit"
                class="ui-btn primary"
                [disabled]="busy() || !changed()"
                i18n="@@climate.energy.save"
              >
                Salvar
              </button>
            </div>
            <p class="quiet" [id]="fieldId + '-hint'" i18n="@@climate.energy.price.hint">
              Está na conta de luz. Sem ele, só aparece o consumo.
            </p>
            @if (error(); as error) {
              <p class="quiet failure" role="alert">{{ error }}</p>
            }
          </form>
        }
        @if (shown().days.length > 0) {
          <h3 class="quiet" i18n="@@climate.energy.days">Dia a Dia</h3>
          <ul class="ui-plain">
            @for (day of shown().days; track day.day) {
              <li>
                <p class="line">
                  <span>{{ day.name }} </span>
                  <strong>{{ day.energy }} </strong>
                  @if (day.cost; as cost) {
                    <span class="cost">{{ cost }}</span>
                  }
                </p>
                <span class="track" aria-hidden="true"
                  ><span class="fill" [style.width.%]="day.percent"></span
                ></span>
              </li>
            }
          </ul>
        }
      </div>
    </app-climate-sheet>
  `,
  styleUrl: './climate-energy-sheet.css',
})
export class ClimateEnergySheet {
  readonly name = input.required<string>();
  readonly energy = input.required<ClimateUnitEnergy>();
  /** The unit is of the person, and so are its price and its token. */
  readonly own = input.required<boolean>();
  readonly renewed = output<void>();
  readonly closed = output<void>();

  protected readonly store = inject(ClimateEnergyStore);
  protected readonly fieldId = 'climate-energy-price';
  protected readonly label = $localize`:@@climate.energy.label:Consumo`;
  protected readonly heading = computed(
    () => $localize`:@@climate.energy.heading:Consumo de ${this.name()}:name:`,
  );
  protected readonly months = [
    { id: 'current', label: $localize`:@@climate.energy.current:Este Mês` },
    { id: 'previous', label: $localize`:@@climate.energy.previous:Mês Anterior` },
  ];
  protected readonly month = signal<'current' | 'previous'>('current');
  protected readonly shown = computed(() =>
    monthOf(this.energy(), this.month(), this.own() ? this.store.price() : null),
  );
  protected readonly until = computed(() => {
    const day = this.energy().readUntil;
    return (
      day && $localize`:@@climate.energy.until:Conta os dias completos, até ${dateText(day)}:day:.`
    );
  });

  protected readonly typed = linkedSignal(() => priceText(this.store.price()));
  protected readonly changed = computed(() => priceOf(this.typed()) !== this.store.price());
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);

  protected async save(text: string): Promise<void> {
    const price = priceOf(text);
    if (this.busy() || price === this.store.price()) return;
    if (price === undefined) {
      this.error.set(
        $localize`:@@climate.energy.price.invalid:Use de 0,01 a 10, com até quatro casas decimais.`,
      );
      return;
    }
    this.busy.set(true);
    this.error.set(null);
    const failure = await this.store.setPrice(price);
    this.busy.set(false);
    this.error.set(failure);
    // What was typed stays in the field, to try again.
    if (failure) this.typed.set(text);
  }
}
