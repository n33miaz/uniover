import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { UnsavedWork } from '../../../core/pwa/unsaved-work';
import { localMeal } from '../data/meals/meal-data-test-kit';
import { setupTraining } from '../data/sync/training-test-kit';
import { CurrentDay } from '../shell/current-day';
import type { EnergyState } from './body-store';
import { BodyEnergyPanel } from './energy-panel';

describe('BodyEnergyPanel', () => {
  let fixture: ComponentFixture<BodyEnergyPanel>;
  let el: HTMLElement;
  const ready: EnergyState = {
    kind: 'ready',
    weightKg: 80,
    bmr: 1700,
    factor: 1.55,
    expenditure: 2635,
    chosen: null,
    target: 2635,
    clamped: false,
  };

  const button = (label: string) =>
    Array.from(el.querySelectorAll<HTMLButtonElement>('button')).find(
      (candidate) => candidate.textContent?.trim() === label,
    )!;

  async function open() {
    const training = setupTraining();
    TestBed.configureTestingModule({ providers: [provideRouter([]), CurrentDay] });
    training.pause();
    await training.trainingDb.meals.bulkPut([
      localMeal('meal-old', { eatenOn: '2025-10-09', kcal: 700 }),
      localMeal('meal-new', { eatenOn: '2025-10-10', kcal: 300 }),
    ]);
    fixture = TestBed.createComponent(BodyEnergyPanel);
    fixture.componentRef.setInput('state', ready);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    el = fixture.nativeElement as HTMLElement;
    return training;
  }

  const typeGoal = (value: string) => {
    const input = el.querySelector<HTMLInputElement>('#body-daily-goal')!;
    input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    fixture.detectChanges();
  };

  it('is clean until the goal is edited, dirty with a changed value, and clean after cancelling', async () => {
    await open();
    const unsaved = TestBed.inject(UnsavedWork);
    expect(unsaved.hasUnsaved()).toBe(false);

    button('Escolher Meta').click();
    fixture.detectChanges();
    // Abrir o campo, com o valor sugerido, ainda não é trabalho a perder.
    expect(unsaved.hasUnsaved()).toBe(false);

    typeGoal('2400');
    expect(unsaved.needsConfirmation()).toBe(true);

    button('Cancelar').click();
    fixture.detectChanges();
    expect(unsaved.hasUnsaved()).toBe(false);
  });

  it('writes the activity factor with a comma and the estimate and the target once each', async () => {
    await open();
    expect(el.querySelector('details')?.textContent).toContain('1,55');
    expect(el.textContent?.match(/2\.635 kcal/g)).toHaveLength(1);
    expect(el.textContent).not.toContain('Meta escolhida: ');
  });

  it('adds up the meals of the new day after midnight', async () => {
    const training = await open();
    const expectConsumed = (kcal: string) =>
      vi.waitFor(
        () => {
          fixture.detectChanges();
          expect(el.querySelector('strong')?.textContent?.trim()).toBe(kcal);
        },
        { timeout: 4000 },
      );
    await expectConsumed('700');

    training.runtime.advance(86_400_000);

    await expectConsumed('300');
  });
});
