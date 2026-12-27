import { ComponentFixture, TestBed } from '@angular/core/testing';
import { UnsavedWork } from '../../../../core/pwa/unsaved-work';
import { setupBody } from '../../data/body/body-data-test-kit';
import type { LocalBodyEntry } from '../../data/body/body-entry';
import type { BodyEntryDraft } from '../../data/body/body-repository';
import { WeightSheet } from './weight-sheet';

describe('WeightSheet', () => {
  let fixture: ComponentFixture<WeightSheet>;
  let el: HTMLElement;

  async function open() {
    setupBody();
    fixture = TestBed.createComponent(WeightSheet);
    fixture.componentRef.setInput('today', '2025-10-09');
    fixture.detectChanges();
    await fixture.whenStable();
    el = fixture.nativeElement as HTMLElement;
  }

  const typeWeight = (value: string) => {
    const input = el.querySelector<HTMLInputElement>('input[type="text"]')!;
    input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
  };

  it('holds back the automatic reload while a weight is typed and not saved', async () => {
    await open();
    const unsaved = TestBed.inject(UnsavedWork);
    expect(unsaved.hasUnsaved()).toBe(false);

    typeWeight('82,4');
    expect(unsaved.hasUnsaved()).toBe(true);
    expect(unsaved.needsConfirmation()).toBe(true);

    // Apagar o que foi digitado devolve a folha ao estado limpo.
    typeWeight('');
    expect(unsaved.hasUnsaved()).toBe(false);
  });

  it('starts a new weighing on the last weight, and only a change counts as work', async () => {
    await open();
    fixture.componentRef.setInput('lastKg', 82.4);
    fixture.detectChanges();
    const field = el.querySelector<HTMLInputElement>('input[type="text"]')!;
    expect(field.value).toBe('82,4');
    expect(TestBed.inject(UnsavedWork).hasUnsaved()).toBe(false);

    el.querySelector<HTMLButtonElement>('.step.more')!.click();
    fixture.detectChanges();
    expect(field.value).toBe('82,5');
    expect(TestBed.inject(UnsavedWork).hasUnsaved()).toBe(true);
  });

  it('stops holding the reload once the sheet is gone', async () => {
    await open();
    typeWeight('80');
    const unsaved = TestBed.inject(UnsavedWork);
    expect(unsaved.hasUnsaved()).toBe(true);

    fixture.destroy();
    expect(unsaved.hasUnsaved()).toBe(false);
  });

  it('follows the new day until a weight is typed, then keeps the day it was typed on', async () => {
    await open();
    const day = el.querySelector<HTMLInputElement>('input[type="date"]')!;
    const turnTo = (today: string) => {
      fixture.componentRef.setInput('today', today);
      fixture.detectChanges();
    };

    turnTo('2025-10-10');
    expect(day.value).toBe('2025-10-10');

    typeWeight('82,4');
    turnTo('2025-10-11');
    expect(day.value).toBe('2025-10-10');
    expect(day.max).toBe('2025-10-11');
  });

  describe('with an existing entry', () => {
    /** Um valor em cada campo que a medição guarda. */
    const FULL = {
      measuredOn: '2025-10-05',
      weightKg: 82.45,
      bodyFatPct: 15,
      fatMethod: 'manual',
      waistCm: 86,
      neckCm: 38,
      hipCm: 99,
      armCm: 35,
      thighCm: 56,
      chestCm: 101,
      abdomenCm: 88,
      forearmCm: 28,
      calfCm: 37,
      armRightCm: 35.5,
      armLeftCm: 35.1,
      forearmRightCm: 28.5,
      forearmLeftCm: 28.1,
      thighRightCm: 56.5,
      thighLeftCm: 56.1,
      calfRightCm: 37.5,
      calfLeftCm: 37.1,
      chestSkinfoldMm: 10,
      abdomenSkinfoldMm: 18,
      thighSkinfoldMm: 14,
      note: 'em jejum',
    } as const satisfies Required<BodyEntryDraft>;

    let kit: ReturnType<typeof setupBody>;
    let entry: LocalBodyEntry;
    let closed: ReturnType<typeof vi.fn<() => void>>;

    async function openEntry(draft: BodyEntryDraft) {
      kit = setupBody();
      const result = await kit.repository.saveEntry(draft);
      if (result.status !== 'saved') throw new Error(result.status);
      entry = result.entry;
      closed = vi.fn<() => void>();
      fixture = TestBed.createComponent(WeightSheet);
      fixture.componentRef.setInput('today', '2025-10-09');
      fixture.componentRef.setInput('entry', entry);
      fixture.componentInstance.closed.subscribe(() => closed());
      fixture.detectChanges();
      await fixture.whenStable();
      el = fixture.nativeElement as HTMLElement;
    }

    const typeDate = (value: string) => {
      const input = el.querySelector<HTMLInputElement>('input[type="date"]')!;
      input.value = value;
      input.dispatchEvent(new Event('input', { bubbles: true }));
    };
    const click = (selector: string) => {
      el.querySelector<HTMLButtonElement>(selector)!.click();
      fixture.detectChanges();
    };
    const save = async () => {
      click('button.primary');
      await vi.waitFor(() => expect(closed).toHaveBeenCalled());
    };
    const removeWeighing = async () => {
      click('button.remove');
      click('button.danger');
      await vi.waitFor(() => expect(closed).toHaveBeenCalled());
    };
    const lastBody = async () => (await kit.outbox()).at(-1)?.body;
    /** A medição mudou em outro aparelho e a folha ainda mostra a de antes. */
    const changeElsewhere = (changes: Partial<LocalBodyEntry>) =>
      kit.repository.applyRemote([
        { ...entry, ...changes, clientUpdatedAt: entry.clientUpdatedAt + 1000 },
      ]);

    it('keeps every other measure of the entry when the weight is corrected', async () => {
      await openEntry(FULL);
      typeWeight('81');
      await save();

      const expected = { ...FULL, weightKg: 81 };
      expect(await kit.repository.get(entry.id)).toMatchObject(expected);
      expect(await lastBody()).toMatchObject(expected);
    });

    it('keeps the stored weight when only the day is corrected', async () => {
      await openEntry(FULL);
      typeDate('2025-10-04');
      await save();

      expect(await kit.repository.get(entry.id)).toMatchObject({
        ...FULL,
        measuredOn: '2025-10-04',
      });
    });

    it('keeps the newest values of what was not touched when the entry changed elsewhere', async () => {
      await openEntry(FULL);
      await changeElsewhere({ measuredOn: '2025-10-03', waistCm: 84, chestCm: 100, note: 'nova' });
      typeWeight('81');
      await save();

      expect(await kit.repository.get(entry.id)).toMatchObject({
        ...FULL,
        measuredOn: '2025-10-03',
        waistCm: 84,
        chestCm: 100,
        note: 'nova',
        weightKg: 81,
      });
    });

    it('keeps the newest weight when only the day is corrected and the weight changed elsewhere', async () => {
      await openEntry(FULL);
      await changeElsewhere({ weightKg: 79.3 });
      typeDate('2025-10-04');
      await save();

      expect(await kit.repository.get(entry.id)).toMatchObject({
        weightKg: 79.3,
        measuredOn: '2025-10-04',
      });
    });

    it('clears only the weight when the deleted weighing holds other measures', async () => {
      await openEntry(FULL);
      await removeWeighing();

      const expected = { ...FULL, weightKg: null };
      expect(await kit.repository.get(entry.id)).toMatchObject(expected);
      expect(await lastBody()).toMatchObject({ ...expected, deleted: false });
    });

    it('clears only the weight when another measure arrived while the sheet was open', async () => {
      await openEntry({ weightKg: 82 });
      await changeElsewhere({ calfLeftCm: 37 });
      await removeWeighing();

      expect(await kit.repository.get(entry.id)).toMatchObject({ weightKg: null, calfLeftCm: 37 });
    });

    it('deletes the entry when the weight is its only measure', async () => {
      await openEntry({ weightKg: 82, note: 'em jejum' });
      await removeWeighing();

      expect(await kit.repository.get(entry.id)).toBeUndefined();
      expect(await lastBody()).toMatchObject({ deleted: true });
    });
  });
});
