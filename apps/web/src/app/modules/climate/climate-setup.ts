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
  viewChild,
} from '@angular/core';
import { registerUnsavedWork } from '../../core/pwa/unsaved-work';
import { canReadPhoneText, readPhoneText } from '../../shared/input/phone-clipboard';
import { TvIcon } from '../../shared/ui/tv-icon';
import { CLIMATE_BRANDS, LG_SITE } from './climate-brands';
import { ClimateIcon } from './climate-icon';
import { ClimateSetupScene, type SetupScene } from './climate-setup-scene';
import type { ClimateFailure } from './climate-store';
import type { ClimateUnit } from './climate-types';

export const SETUP_STEPS = ['brand', 'app', 'site', 'create', 'paste', 'done'] as const;
export type SetupStep = (typeof SETUP_STEPS)[number];

/** Why the connection stopped, and the step that solves it. */
interface Problem {
  readonly step: SetupStep;
  readonly text: string;
  /** The token itself is wrong: the way out is another one. */
  readonly token?: boolean;
}

/**
 * The first setup of the air, one step at a time. Each new step takes the focus to its title. The token lives in one signal
 * until it is sent, and nowhere else: going back and forth keeps it.
 */
@Component({
  selector: 'app-climate-setup',
  imports: [ClimateIcon, ClimateSetupScene, TvIcon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './climate-setup.html',
  styleUrl: './climate-setup.css',
})
export class ClimateSetup {
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);
  private readonly field = viewChild<ElementRef<HTMLInputElement>>('field');

  /** The saved token stopped working: starts where a new one is made, and says why. */
  readonly refused = input(false);
  readonly units = input<readonly ClimateUnit[]>([]);
  /** Sends the token; gives why it failed, or `null`. */
  readonly connect = input.required<(token: string) => Promise<ClimateFailure | null>>();
  readonly finished = output<void>();

  protected readonly steps = SETUP_STEPS;
  protected readonly ready = CLIMATE_BRANDS.filter((brand) => brand.ready);
  protected readonly soon = CLIMATE_BRANDS.filter((brand) => !brand.ready);
  protected readonly site = LG_SITE;
  protected readonly canPaste = canReadPhoneText();

  protected readonly step = linkedSignal<SetupStep>(() => (this.refused() ? 'create' : 'brand'));
  protected readonly at = computed(() => SETUP_STEPS.indexOf(this.step()));
  protected readonly problem = linkedSignal<Problem | null>(() =>
    this.refused()
      ? {
          step: 'create',
          text: $localize`:@@climate.refused:A marca não aceita mais o token guardado. Crie outro.`,
        }
      : null,
  );
  /** The site was opened from here: the main button becomes the one that goes on. */
  protected readonly opened = signal(false);
  protected readonly token = signal('');
  protected readonly busy = signal(false);
  protected readonly refusedToken = computed(
    () => this.step() === 'paste' && !this.busy() && this.problem()?.token === true,
  );
  /** The wait for the maker, and its refusal, have a drawing of their own. */
  protected readonly scene = computed<SetupScene>(() =>
    this.busy() || this.refusedToken() ? 'link' : this.step(),
  );

  constructor() {
    registerUnsavedWork(() => this.token() !== '');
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

  /** With the terms accepted the token that is already here goes again, without the steps in between. */
  protected next(): void {
    const sendsAgain = this.problem()?.step === 'app' && this.token() !== '';
    this.step.set(sendsAgain ? 'paste' : SETUP_STEPS[this.at() + 1]);
  }

  protected type(text: string): void {
    this.token.set(text);
    this.problem.set(null);
  }

  /** Called inside the tap, as the clipboard asks. Without a text the person pastes by hand. */
  protected async paste(): Promise<void> {
    const text = (await readPhoneText())?.trim();
    if (text) this.type(text);
    else this.field()?.nativeElement.focus();
  }

  protected async send(event: Event): Promise<void> {
    event.preventDefault();
    const token = this.token().trim();
    if (this.busy() || !token) return;
    this.busy.set(true);
    this.problem.set(null);
    const failure = await this.connect()(token);
    this.busy.set(false);
    if (!failure) {
      this.token.set('');
      this.step.set('done');
      return;
    }
    const step = failure.kind === 'climate-terms-pending' ? 'app' : 'paste';
    this.problem.set({
      step,
      text: failure.text,
      token: failure.kind === 'climate-token-refused',
    });
    this.step.set(step);
  }

  private focusTitle(): void {
    this.host.nativeElement.querySelector<HTMLElement>('.step-title')?.focus();
  }
}
