import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, vi } from 'vitest';
import { setupBody } from '../../data/body/body-data-test-kit';
import type { LocalPhysicalAssessment } from '../../data/physical-assessments/physical-assessment';
import { assessmentBodyFingerprint, assessmentBodyTransferKey } from './assessment-body-transfer';
import { AssessmentBodyTransferFlow } from './assessment-body-transfer-flow';

type Measure = NonNullable<LocalPhysicalAssessment['measurements']>[number];

const weight: Measure = { type: 'weight', reportedValue: 82.4, unit: 'kg', kind: 'measured' };
const waist: Measure = { type: 'waist', reportedValue: 86, unit: 'cm', kind: 'measured' };

function assessment(
  measurements: Measure[] = [weight, waist],
  id = 'assessment-a',
): LocalPhysicalAssessment {
  return { id, assessedOn: '2025-09-08', measurements, createdAt: 1, updatedAt: 1 };
}

const [WEIGHT, WAIST] = ['measurement-0', 'measurement-1'];

describe('AssessmentBodyTransferFlow', () => {
  afterEach(() => vi.restoreAllMocks());

  function setup(row: LocalPhysicalAssessment | null = assessment()) {
    const kit = setupBody();
    const current = signal(row);
    const onSaved = vi.fn();
    const create = () =>
      TestBed.runInInjectionContext(() => new AssessmentBodyTransferFlow(current, onSaved));
    return { ...kit, current, onSaved, create, flow: create() };
  }

  /** Registers the chosen candidates of the assessment on screen, as the panel does. */
  async function transfer(flow: AssessmentBodyTransferFlow, ...keys: string[]) {
    await flow.open();
    for (const key of keys) flow.toggle(key, true);
    await flow.save();
  }

  it('stays closed while there is no assessment on screen', async () => {
    const { flow } = setup(null);

    await flow.open();

    expect(flow.opened()).toBe(false);
    expect(flow.loading()).toBe(false);
    expect(flow.note()).toBe('');
    expect(flow.noteTooLong()).toBe(false);
  });

  it('opens with nothing chosen and every compatible measure pending', async () => {
    const { flow } = setup();

    const opening = flow.open();
    expect(flow.loading()).toBe(true);
    expect(flow.checkComplete()).toBe(false);
    await opening;

    expect(flow.opened()).toBe(true);
    expect(flow.loading()).toBe(false);
    expect(flow.checkComplete()).toBe(true);
    expect(flow.already()).toBe(false);
    expect(flow.candidates().map(({ field }) => field)).toEqual(['weightKg', 'waistCm']);
    expect(flow.selected()).toEqual([]);
    expect(flow.isDone('weightKg')).toBe(false);
  });

  it('does not report as already transferred an assessment with nothing to copy', async () => {
    const { flow } = setup(assessment([]));

    await flow.open();

    expect(flow.checkComplete()).toBe(true);
    expect(flow.candidates()).toEqual([]);
    expect(flow.already()).toBe(false);
  });

  it('keeps the chosen fields unique, in the order of the assessment, with their note', async () => {
    const { flow } = setup();
    await flow.open();

    flow.toggle(WAIST, true);
    flow.toggle(WEIGHT, true);
    flow.toggle(WEIGHT, true);

    expect(flow.selected().map(({ key }) => key)).toEqual([WEIGHT, WAIST]);
    expect(flow.note()).toContain('Campos: peso, cintura/abdômen');

    flow.toggle(WEIGHT, false);

    expect(flow.isSelected(WEIGHT)).toBe(false);
    expect(flow.isSelected(WAIST)).toBe(true);
    expect(flow.note()).not.toContain('peso');
  });

  it('forgets the choice when it closes', async () => {
    const { flow, repository } = setup();
    await flow.open();
    flow.toggle(WEIGHT, true);

    flow.close();

    expect(flow.opened()).toBe(false);
    expect(flow.selected()).toEqual([]);
    await flow.save();
    expect(await repository.entries()).toEqual([]);
  });

  it('registers only the chosen fields, marks them and then closes', async () => {
    const { flow, repository, trainingDb, onSaved } = setup();
    onSaved.mockImplementation(() => expect(flow.opened()).toBe(true));

    await transfer(flow, WAIST);

    const entries = await repository.entries();
    expect(entries).toEqual([
      expect.objectContaining({ measuredOn: '2025-09-08', waistCm: 86, weightKg: null }),
    ]);
    expect(onSaved).toHaveBeenCalledTimes(1);
    expect(flow.opened()).toBe(false);
    expect(flow.saving()).toBe(false);
    expect(flow.error()).toBe('');
    expect(flow.isDone('waistCm')).toBe(true);
    const fingerprint = await assessmentBodyFingerprint(assessment());
    const marker = await trainingDb.meta.get(assessmentBodyTransferKey(fingerprint, 'waistCm'));
    expect(marker?.value).toBe(entries[0].id);
  });

  it('refuses to register a field twice and still accepts the pending one', async () => {
    const { flow, repository } = setup();
    await transfer(flow, WEIGHT);
    await flow.open();

    expect(flow.isDone('weightKg')).toBe(true);
    expect(flow.isDone('waistCm')).toBe(false);
    expect(flow.already()).toBe(false);

    flow.toggle(WEIGHT, true);
    flow.toggle(WAIST, true);
    await flow.save();
    expect(await repository.entries()).toHaveLength(1);

    flow.toggle(WEIGHT, false);
    await flow.save();
    expect(await repository.entries()).toHaveLength(2);

    await flow.open();
    expect(flow.already()).toBe(true);
  });

  it('recognizes a re-import of the same record by what was registered on this device', async () => {
    const { flow, current, create } = setup();
    await transfer(flow, WEIGHT, WAIST);
    current.set(assessment([weight, waist], 'assessment-b'));

    const again = create();
    await again.open();

    expect(again.already()).toBe(true);
  });

  it('offers a field again once its Body entry is deleted', async () => {
    const { flow, repository, current } = setup();
    await transfer(flow, WEIGHT);
    const [entry] = await repository.entries();
    await repository.softDeleteEntry(entry.id);
    current.set(assessment([weight, waist], 'assessment-b'));

    await flow.open();

    expect(flow.isDone('weightKg')).toBe(false);
  });

  it('offers a field again to a re-import once its Body value is edited', async () => {
    const { flow, repository, current } = setup();
    await transfer(flow, WEIGHT);
    const [entry] = await repository.entries();
    await repository.updateEntry(entry.id, { weightKg: 80 });
    current.set(assessment([weight, waist], 'assessment-b'));

    await flow.open();

    expect(flow.isDone('weightKg')).toBe(false);
  });

  it.each([
    ['a note without the assessment marker', 'anotação manual'],
    ['a note listing other fields', '[assessment:outra] [assessment-fields:weightKg]'],
  ])('does not trust a local mark that points to %s', async (_case, note) => {
    const { flow, repository, trainingDb } = setup();
    const saved = await repository.saveEntry({ measuredOn: '2025-09-08', waistCm: 86, note });
    if (saved.status !== 'saved') throw new Error('seed entry not saved');
    const fingerprint = await assessmentBodyFingerprint(assessment());
    await trainingDb.meta.put({
      key: assessmentBodyTransferKey(fingerprint, 'waistCm'),
      value: saved.entry.id,
    });

    await flow.open();

    expect(flow.checkComplete()).toBe(true);
    expect(flow.isDone('waistCm')).toBe(false);
  });

  it('blocks registering while the history cannot be read, until a retry works', async () => {
    const { flow, repository } = setup();
    const entries = vi.spyOn(repository, 'entries').mockRejectedValueOnce(new Error('closed'));
    await flow.open();
    flow.toggle(WEIGHT, true);
    expect(flow.error()).toBe('');
    const save = vi.spyOn(repository, 'saveEntry');
    await flow.save();

    expect(flow.loading()).toBe(false);
    expect(flow.checkComplete()).toBe(false);
    expect(save).not.toHaveBeenCalled();

    entries.mockRejectedValueOnce(new Error('closed'));
    await flow.open();
    expect(flow.error()).toContain('Não foi possível conferir o histórico');

    await flow.open();
    expect(flow.error()).toBe('');
    expect(flow.checkComplete()).toBe(true);
  });

  it('does not register a choice whose note would not fit in the Body history', async () => {
    const measures: Measure[] = [
      weight,
      waist,
      { type: 'body-fat', reportedValue: 15, unit: '%', kind: 'measured' },
      { type: 'neck', reportedValue: 38, unit: 'cm', kind: 'measured' },
      { type: 'hip', reportedValue: 94, unit: 'cm', kind: 'measured' },
      { type: 'thigh', reportedValue: 58, unit: 'cm', kind: 'measured' },
    ];
    const { flow, repository } = setup(assessment(measures, 'a'.repeat(170)));
    await flow.open();
    for (const { key } of flow.candidates()) flow.toggle(key, true);
    const save = vi.spyOn(repository, 'saveEntry');

    await flow.save();

    expect(flow.noteTooLong()).toBe(true);
    expect(save).not.toHaveBeenCalled();
  });

  it.each([
    ['storage-full', { status: 'storage-full' as const }, 'Sem espaço no aparelho'],
    ['invalid', { status: 'invalid' as const, issues: [] }, 'não podem ser registradas'],
    ['not-found', { status: 'not-found' as const }, 'Não foi possível registrar'],
    ['a thrown failure', new Error('closed'), 'Não foi possível registrar'],
  ])('keeps the choice open and explains %s', async (_case, outcome, message) => {
    const { flow, repository, onSaved } = setup();
    const save = vi.spyOn(repository, 'saveEntry');
    if (outcome instanceof Error) save.mockRejectedValue(outcome);
    else save.mockResolvedValue(outcome);

    await transfer(flow, WEIGHT);

    expect(flow.error()).toContain(message);
    expect(flow.opened()).toBe(true);
    expect(flow.saving()).toBe(false);
    expect(flow.isSelected(WEIGHT)).toBe(true);
    expect(flow.isDone('weightKg')).toBe(false);
    expect(onSaved).not.toHaveBeenCalled();

    flow.toggle(WAIST, true);
    expect(flow.error()).toBe('');
  });

  it('does not register again when only the local mark fails to be written', async () => {
    const { flow, repository, trainingDb, onSaved } = setup();
    vi.spyOn(trainingDb.meta, 'put').mockRejectedValue(new Error('closed'));

    await transfer(flow, WEIGHT);
    await flow.save();

    expect(await repository.entries()).toHaveLength(1);
    expect(flow.isDone('weightKg')).toBe(true);
    expect(flow.error()).toContain('Não foi possível registrar');
    expect(onSaved).not.toHaveBeenCalled();
  });
});
