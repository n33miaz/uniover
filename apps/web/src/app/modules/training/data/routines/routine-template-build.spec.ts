import { TEMPLATES_DTO, setupRoutines } from './routine-data-test-kit';
import { toRoutineTemplates } from './routine';
import { buildTemplateRoutines } from './routine-template-build';

const [TEMPLATE] = toRoutineTemplates(TEMPLATES_DTO);
const RUNTIME = { now: () => 1_000 } as Parameters<typeof buildTemplateRoutines>[1];

describe('buildTemplateRoutines', () => {
  it('writes nothing and reports every slug when the local catalog is empty', async () => {
    const t = setupRoutines();
    await t.trainingDb.exercises.clear();

    const built = await buildTemplateRoutines(t.trainingDb, RUNTIME, TEMPLATE, {
      active: true,
      programId: null,
      basePosition: 0,
    });

    expect(built.writes).toEqual([]);
    expect(built.missing).toEqual(['supino', 'crucifixo', 'rosca', 'triceps']);
  });
});
