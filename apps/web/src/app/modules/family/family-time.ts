import { Component, afterNextRender, computed, inject, input, signal } from '@angular/core';
import { problemOf } from '../../core/auth/api-problem';
import type { FamilyTime as Usage } from '../../shared/usage/usage-days';
import { UsageWeek } from '../../shared/usage/usage-week';
import { UsageWeekShape } from '../../shared/usage/usage-week-shape';
import { LoadingFrame } from '../../shared/ui/skeleton/loading-frame';
import { FamilyApi } from './family-api';

/**
 * "Tempo de Uso" of a person of the family, only with the things of who sees it. It is read after the page and apart from it. An
 * API that does not have it, and one that measures nothing, leave no trace.
 */
@Component({
  selector: 'app-family-time',
  imports: [LoadingFrame, UsageWeek, UsageWeekShape],
  template: `
    @if (!gone()) {
      <section
        class="group late ui-collapse"
        aria-labelledby="family-time"
        [animate.leave]="'leaving'"
      >
        <div class="ui-collapse-inner">
          <div class="group-body" [class.ui-rise]="entering()">
            <h2 id="family-time" class="ui-section-label" i18n="@@family.time">Tempo de Uso</h2>
            @if (usage(); as usage) {
              <div class="use ui-card"><app-usage-week [usage]="usage" [key]="'family'" /></div>
            } @else if (failed()) {
              <p class="ui-notice bad" role="alert" i18n="@@family.time.failed">
                Não deu para ver o tempo de uso.
              </p>
              <button type="button" class="ui-btn block" (click)="load()" i18n="@@family.retry">
                Tentar de Novo
              </button>
            } @else {
              <app-loading-frame
                label="Carregando o tempo de uso…"
                i18n-label="@@family.time.loading"
                [reload]="false"
                (retried)="load()"
              >
                <div class="use ui-card"><app-usage-week-shape /></div>
              </app-loading-frame>
            }
          </div>
        </div>
      </section>
    }
  `,
  styleUrl: './family.css',
})
export class FamilyTime {
  private readonly api = inject(FamilyApi);

  readonly userId = input.required<string>();
  /** The page is coming in for the first time. */
  readonly entering = input(false);

  protected readonly usage = signal<Usage | null>(null);
  protected readonly failed = signal<unknown>(null);
  protected readonly gone = computed(
    () =>
      problemOf(this.failed())?.status === 404 ||
      this.usage()?.modules.some(({ measured }) => measured) === false,
  );

  constructor() {
    afterNextRender(() => void this.load());
  }

  protected async load(): Promise<void> {
    this.failed.set(null);
    try {
      this.usage.set(await this.api.usage(this.userId()));
    } catch (error) {
      this.failed.set(error);
    }
  }
}
