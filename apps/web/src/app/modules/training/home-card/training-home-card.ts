import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  signal,
  untracked,
} from '@angular/core';
import { AccountScope } from '../../../core/session/account-scope';
import { TrainingAccountDbs } from '../data/training-account-dbs';
import { TrainingDayCard } from './training-day-card';
import { TrainingCardData } from './training-card-data';

/**
 * "Treino" in its card of the home. Like the module, it opens only the database of the account in use and builds everything
 * again when the account changes. It reads what the device has: who asks the server is the module, when it opens.
 * Nothing is opened before its card comes to the front, and it stays drawn when another one does.
 */
@Component({
  selector: 'app-training-home-card',
  imports: [TrainingCardData, TrainingDayCard],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './training-home-card.css',
  template: `
    @for (account of accounts(); track account) {
      <ng-container appTrainingCardData>
        <app-training-day-card [current]="current()" />
      </ng-container>
    } @empty {
      <div class="box" aria-hidden="true">
        <span class="ui-skeleton"></span>
        <span class="ui-skeleton"></span>
      </div>
    }
  `,
})
export class TrainingHomeCard {
  /** This is the card in front. The home tells it. */
  readonly current = input(false);

  private readonly account = inject(AccountScope);
  private readonly dbs = inject(TrainingAccountDbs);
  private readonly readyFor = signal<string | null>(null);
  protected readonly accounts = computed(() => {
    const id = this.account.id();
    return id !== null && this.readyFor() === id ? [id] : [];
  });

  constructor() {
    effect(() => {
      const id = this.account.id();
      this.account.legacyDecided();
      if (id === null || !this.current()) return;
      untracked(() => {
        const handle = this.dbs.ensure(id);
        if (handle.isReady()) this.readyFor.set(id);
        else void handle.ready.then(() => this.account.id() === id && this.readyFor.set(id));
      });
    });
  }
}
