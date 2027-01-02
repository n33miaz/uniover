import { DestroyRef, Directive, inject } from '@angular/core';
import { OfflineQueue } from '../../../core/offline-queue/offline-queue';
import { QUEUE_BOUND_ACCOUNT } from '../../../core/offline-queue/queue-account';
import { AccountScope } from '../../../core/session/account-scope';
import { CatalogRepository } from '../data/catalog/catalog-repository';
import { provideProgressData } from '../data/progress/progress-data.providers';
import { provideRoutinesData } from '../data/routines/routines-resource-sync';
import { provideSessionsData } from '../data/sessions/sessions-resource-sync';
import { TrainingSync } from '../data/sync/training-sync';
import { TrainingAccountDbs } from '../data/training-account-dbs';
import { TRAINING_DB } from '../data/training-db';

/**
 * The part of `TrainingAccountData` that the card reads, for the account in use: its database, its queue, the routines and the
 * workouts. The rest of the module (food, body, export, its screens) would more than double what the home loads.
 */
@Directive({
  selector: '[appTrainingCardData]',
  providers: [
    { provide: QUEUE_BOUND_ACCOUNT, useFactory: () => inject(AccountScope).id() },
    OfflineQueue,
    {
      provide: TRAINING_DB,
      useFactory: () => {
        const dbs = inject(TrainingAccountDbs);
        const lease = dbs.lease(inject(QUEUE_BOUND_ACCOUNT)!);
        inject(DestroyRef).onDestroy(() => dbs.release(lease));
        return lease.db;
      },
    },
    TrainingSync,
    CatalogRepository,
    provideRoutinesData(),
    provideSessionsData(),
    provideProgressData(),
  ],
})
export class TrainingCardData {}
