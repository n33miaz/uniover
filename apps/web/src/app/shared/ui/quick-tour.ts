import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  computed,
  effect,
  inject,
  input,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { AccountScope } from '../../core/session/account-scope';
import { TourMarks } from './tour/tour-marks';

const DAY_MS = 24 * 60 * 60 * 1000;

/** Um aviso breve, exibido uma vez por conta e versão neste aparelho. */
@Component({
  selector: 'app-quick-tour',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (available()) {
      <button
        #info
        type="button"
        class="secondary ui-btn info"
        [attr.aria-label]="heading()"
        [attr.aria-expanded]="opened()"
        (click)="toggle()"
      >
        <span aria-hidden="true" i18n="@@tour.icon">i</span>
      </button>
      @if (opened()) {
        <aside class="tour ui-card" [attr.aria-label]="heading()">
          <p role="status">{{ steps()[currentStep()] }}</p>
          <div class="actions">
            <button type="button" class="secondary ui-btn" (click)="close()">
              <span i18n="@@tour.close">Fechar</span>
            </button>
            <button type="button" class="primary ui-btn" (click)="next()">
              @if (currentStep() < steps().length - 1) {
                <span i18n="@@tour.next">Próximo</span>
              } @else {
                <span i18n="@@tour.done">Entendi</span>
              }
            </button>
          </div>
        </aside>
      }
    }
  `,
  styles: `
    :host {
      position: relative;
      display: block;
    }
    .info {
      min-width: var(--tap);
      min-height: var(--tap);
      font-weight: 750;
    }
    .tour {
      margin-block-start: var(--space-2);
      padding: var(--space-3);
    }
    .tour p {
      margin: 0 0 var(--space-2);
    }
    .actions {
      display: flex;
      flex-wrap: wrap;
      gap: var(--space-2);
    }
    .actions button {
      min-height: var(--tap);
    }
  `,
})
export class QuickTour {
  readonly tourId = input.required<string>();
  readonly heading = input.required<string>();
  readonly steps = input.required<readonly string[]>();
  readonly days = input(30);

  private readonly account = inject(AccountScope);
  private readonly marks = inject(TourMarks);
  private readonly info = viewChild<ElementRef<HTMLButtonElement>>('info');
  private readonly key = computed(() => {
    const account = this.account.id();
    return account === null ? null : `uniover.quick-tour.${account}.${this.tourId()}`;
  });
  private readonly hasSteps = computed(() => this.steps().length > 0);

  protected readonly opened = signal(false);
  protected readonly available = signal(false);
  protected readonly step = signal(0);
  protected readonly currentStep = computed(() =>
    Math.min(this.step(), Math.max(0, this.steps().length - 1)),
  );

  constructor() {
    effect(() => {
      const key = this.key();
      const hasSteps = this.hasSteps();
      const days = this.days();
      untracked(() => {
        if (key === null || !hasSteps || days <= 0) {
          this.available.set(false);
          this.opened.set(false);
          return;
        }
        const now = Date.now();
        const stored = Number(this.marks.get(key));
        const seenAt = Number.isFinite(stored) && stored > 0 ? stored : undefined;
        // Sem armazenamento, a marca vale enquanto o app estiver aberto.
        if (seenAt === undefined) this.marks.set(key, String(now));
        this.step.set(0);
        this.available.set(seenAt === undefined || now - seenAt < days * DAY_MS);
        this.opened.set(seenAt === undefined);
      });
    });
  }

  protected toggle(): void {
    if (this.opened()) this.close();
    else this.opened.set(true);
  }

  protected next(): void {
    const current = this.currentStep();
    if (current >= this.steps().length - 1) this.close();
    else this.step.set(current + 1);
  }

  protected close(): void {
    this.opened.set(false);
    this.step.set(0);
    this.info()?.nativeElement.focus();
  }
}
