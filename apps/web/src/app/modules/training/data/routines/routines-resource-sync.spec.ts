import { TestBed } from '@angular/core/testing';
import { TRAINING_RESOURCE_SYNCS } from '../sync/resource-sync';
import { routineDto, setupRoutines } from './routine-data-test-kit';
import { ProgramResourceSync, RoutinesResourceSync } from './routines-resource-sync';

function setup() {
  const t = setupRoutines();
  const resources = TestBed.inject(TRAINING_RESOURCE_SYNCS);
  return {
    ...t,
    routines: resources.find((r) => r instanceof RoutinesResourceSync)!,
    program: resources.find((r) => r instanceof ProgramResourceSync)!,
  };
}

const PROGRAM = {
  programId: 'duplo',
  updatedAt: '2026-10-01T10:00:00Z',
  clientUpdatedAt: '2026-10-01T10:00:00Z',
};

describe('routines and program resource sync', () => {
  it('rejects the page when the device cannot store it, so the cursor does not move on', async () => {
    const t = setup();
    t.trainingDb.close();

    await expect(t.routines.merge([routineDto('r1')])).rejects.toMatchObject({
      name: 'DatabaseClosedError',
    });
    await expect(t.program.merge([PROGRAM])).rejects.toMatchObject({ name: 'DatabaseClosedError' });
  });

  it('reports a storage failure of the duplicate cleanup that runs after a pass', async () => {
    const t = setup();
    t.trainingDb.close();

    await expect(t.routines.afterPass!()).rejects.toMatchObject({ name: 'DatabaseClosedError' });
  });
});
