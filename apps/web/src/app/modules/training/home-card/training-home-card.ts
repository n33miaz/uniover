import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import { AccountScope } from '../../../core/session/account-scope';
import { Skeleton } from '../../../shared/ui/skeleton/skeleton';
import { TrainingAccountDbs } from '../data/training-account-dbs';
import { TrainingDayCard } from './training-day-card';
import { TrainingCardData } from './training-card-data';

/**
 * "Treino" in its card of the home. Like the module, it opens only the database of the account in use and builds everything
 * again when the account changes. It reads what the device has: who asks the server is the module, when it opens.
 */
@Component({
  selector: 'app-training-home-card',
  imports: [Skeleton, TrainingCardData, TrainingDayCard],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './training-home-card.css',
  template: `
    @for (account of accounts(); track account) {
      <ng-container appTrainingCardData>
        <app-training-day-card />
      </ng-container>
    } @empty {
      <span appSkeleton class="wait"></span>
      <span appSkeleton class="wait key"></span>
    }
  `,
})
export class TrainingHomeCard {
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
      if (id === null) return;
      untracked(() => {
        const handle = this.dbs.ensure(id);
        if (handle.isReady()) this.readyFor.set(id);
        else void handle.ready.then(() => this.account.id() === id && this.readyFor.set(id));
      });
    });
  }
}
