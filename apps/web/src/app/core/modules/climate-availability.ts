import { Injectable } from '@angular/core';
import { DailyAnswer } from './daily-answer';

/** Whether the API has the air conditioners on. */
@Injectable({ providedIn: 'root' })
export class ClimateAvailability extends DailyAnswer {
  protected readonly prefix = 'uniover.climate.v1.';
  protected readonly path = 'climate/units';

  protected isOn(): boolean {
    return true;
  }
}
