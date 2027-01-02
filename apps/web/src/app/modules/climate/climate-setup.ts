import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  effect,
  inject,
  input,
  linkedSignal,
  output,
  signal,
} from '@angular/core';
import { TvIcon } from '../../shared/ui/tv-icon';
import { CLIMATE_BRANDS, LG_SITE } from './climate-brands';

export const SETUP_STEPS = ['brand', 'app', 'site', 'create'] as const;
export type SetupStep = (typeof SETUP_STEPS)[number];

/**
 * The first setup of the air, one step at a time. Each new step takes the focus to its title.
 */
@Component({
  selector: 'app-climate-setup',
  imports: [TvIcon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './climate-setup.html',
  styleUrl: './climate-setup.css',
})
export class ClimateSetup {
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);

  /** The saved token stopped working: starts where a new one is made. */
  readonly refused = input(false);
  /** The token is made. */
  readonly finished = output<void>();

  protected readonly steps = SETUP_STEPS;
  protected readonly ready = CLIMATE_BRANDS.filter((brand) => brand.ready);
  protected readonly soon = CLIMATE_BRANDS.filter((brand) => !brand.ready);
  protected readonly site = LG_SITE;

  protected readonly step = linkedSignal<SetupStep>(() => (this.refused() ? 'create' : 'brand'));
  protected readonly at = computed(() => SETUP_STEPS.indexOf(this.step()));
  /** The site was opened from here: the main button becomes the one that goes on. */
  protected readonly opened = signal(false);

  constructor() {
    let first = true;
    effect(() => {
      this.step();
      if (!first) afterNextRender(() => this.focusTitle(), { injector: this.injector });
      first = false;
    });
  }

  protected back(): void {
    this.step.set(SETUP_STEPS[this.at() - 1]);
  }

  protected next(): void {
    const next = SETUP_STEPS[this.at() + 1];
    if (next) this.step.set(next);
    else this.finished.emit();
  }

  private focusTitle(): void {
    this.host.nativeElement.querySelector<HTMLElement>('.step-title')?.focus();
  }
}
