import { TestBed } from '@angular/core/testing';
import { TrainingSync } from '../sync/training-sync';
import {
  closeBeforeQueue,
  localExercise,
  setupTraining,
} from '../sync/training-test-kit';
import type { TrainingDb } from '../training-db';
import { CatalogRepository } from './catalog-repository';
import { CatalogWriter, CustomExerciseDraft } from './catalog-writer';

const DRAFT: CustomExerciseDraft = {
  name: '  Remada na polia  ',
  primaryMuscles: ['middle_back', 'lats'],
  secondaryMuscles: ['biceps'],
  equipment: 'cable',
  recordType: 'weight_reps',
  instructions: ['Puxe até o abdômen.', '  ', 'Volte devagar.'],
};

function setup(db?: TrainingDb) {
  const t = setupTraining(db);
  t.pause();
  return {
    ...t,
    writer: TestBed.inject(CatalogWriter),
    repository: TestBed.inject(CatalogRepository),
    outbox: () => t.db.outbox.orderBy('createdAt').toArray(),
  };
}

describe('exercise saved just before the app was closed', () => {
  async function reopen(db: TrainingDb) {
    TestBed.resetTestingModule();
    const reopened = setup(db);
    await TestBed.inject(TrainingSync).start();
    return reopened.outbox();
  }

  it('is queued again on the next start', async () => {
    const t = setup();
    await closeBeforeQueue(t.queue(), () => t.writer.saveCustomExercise(DRAFT));

    const queued = await reopen(t.trainingDb);

    const [row] = await t.trainingDb.exercises.toArray();
    expect(queued).toHaveLength(1);
    expect(queued[0]).toMatchObject({
      method: 'PUT',
      module: 'training',
      url: `/api/v1/training/exercises/${row.id}`,
      body: { name: 'Remada na polia', deleted: false },
    });
  });

  it('queues again the load step of a catalog exercise', async () => {
    const t = setup();
    await t.repository.applyRemote([localExercise('supino')]);
    await closeBeforeQueue(t.queue(), () => t.writer.setStepKg('supino', 1.25));

    const queued = await reopen(t.trainingDb);

    expect(queued).toHaveLength(1);
    expect(queued[0]).toMatchObject({
      url: '/api/v1/training/exercises/supino/step',
      body: { stepKg: 1.25 },
    });
  });
});
