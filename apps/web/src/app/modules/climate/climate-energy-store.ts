import { HttpClient } from '@angular/common/http';
import { Injectable, computed, inject, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import type { components } from '../../core/api/generated/schema';
import { APP_CONFIG } from '../../core/config/app-config';
import { failureText } from './climate-labels';

export type ClimateEnergyAnswer = components['schemas']['ClimateEnergyResponse'];
export type ClimateUnitEnergy = ClimateEnergyAnswer['units'][number];

const ENERGY = `${APP_CONFIG.apiBase}/v1/climate/energy`;

/**
 * The energy of the units, read only when someone looks for it: the first reading of a day makes the API ask the maker. The
 * last answer stays while the next one comes.
 */
@Injectable()
export class ClimateEnergyStore {
  private readonly http = inject(HttpClient);
  private readonly answer = signal<ClimateEnergyAnswer | null>(null);
  private reading = false;

  /** What the person pays for a kWh, or `null` when it was not told. */
  readonly price = computed(() => {
    const price = this.answer()?.price ?? null;
    return price === null ? null : Number(price);
  });
  /** The token of the account does not let the energy be read. */
  readonly denied = computed(() => this.answer()?.permission === 'missing');

  of(id: string): ClimateUnitEnergy | undefined {
    return this.answer()?.units.find((unit) => unit.id === id);
  }

  async read(): Promise<void> {
    if (this.reading) return;
    this.reading = true;
    try {
      this.answer.set(await firstValueFrom(this.http.get<ClimateEnergyAnswer>(ENERGY)));
    } catch {
      // What was read before stays; without it there is nothing to show, and the next opening asks again.
    } finally {
      this.reading = false;
    }
  }

  /** Shows the new price at once and puts the old one back when it is refused. Gives why, or `null`. */
  async setPrice(price: number | null): Promise<string | null> {
    const before = this.price();
    this.keepPrice(price);
    try {
      await firstValueFrom(this.http.put(`${ENERGY}/price`, { price }));
      // A reading that left before the change may have brought the old price.
      this.keepPrice(price);
      return null;
    } catch (error) {
      this.keepPrice(before);
      return failureText(error);
    }
  }

  private keepPrice(price: number | null): void {
    this.answer.update((answer) => answer && { ...answer, price });
  }
}
