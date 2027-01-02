import { ChangeDetectionStrategy, Component, inject, model } from '@angular/core';
import { ClimateSetup } from './climate-setup';
import { ClimateStore, type ClimateFailure } from './climate-store';

/**
 * Connects the account of the maker through the steps of `ClimateSetup`. A connected account would take the steps off the
 * page at once: `held` keeps them there until the person opens the control.
 */
@Component({
  selector: 'app-climate-connect',
  imports: [ClimateSetup],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <app-climate-setup
      [refused]="refused"
      [units]="store.units()"
      [connect]="connect"
      (finished)="held.set(false)"
    />
  `,
})
export class ClimateConnect {
  protected readonly store = inject(ClimateStore);
  readonly held = model(false);
  /** The maker no longer takes the saved token: the steps start where a new one is made. */
  protected readonly refused = this.store.connection() === 'refused';

  protected readonly connect = async (token: string): Promise<ClimateFailure | null> => {
    const before = this.held();
    this.held.set(true);
    const failure = await this.store.connect(token);
    if (failure) this.held.set(before);
    // Without a unit there is nothing to celebrate: the page says what is missing.
    else if (this.store.units().length === 0) this.held.set(false);
    return failure;
  };
}
