import { ComponentFixture, TestBed } from '@angular/core/testing';
import { UnsavedWork } from '../../../core/pwa/unsaved-work';
import { setupBody } from '../data/body/body-data-test-kit';
import type { LocalBodyProfile } from '../data/body/body-profile';
import { ProfileRepository } from '../data/body/profile-repository';
import { BodyProfileSheet } from './profile-sheet';

describe('BodyProfileSheet', () => {
  let fixture: ComponentFixture<BodyProfileSheet>;
  let el: HTMLElement;

  function open(profile: LocalBodyProfile | null) {
    setupBody();
    fixture = TestBed.createComponent(BodyProfileSheet);
    fixture.componentRef.setInput('today', '2025-10-09');
    fixture.componentRef.setInput('profile', profile);
    fixture.detectChanges();
    el = fixture.nativeElement as HTMLElement;
  }

  const typeHeight = (value: string) => {
    const input = el.querySelector<HTMLInputElement>('input.ui-input')!;
    input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    fixture.detectChanges();
  };

  const saved = {
    heightCm: 175,
    birthDate: '1995-06-15',
    sex: 'male',
    activityFactor: 1.55,
    updatedAt: 1,
    clientUpdatedAt: 1,
  } as LocalBodyProfile;

  it('is clean when opened empty or with the saved profile', () => {
    open(null);
    expect(TestBed.inject(UnsavedWork).hasUnsaved()).toBe(false);
    fixture.destroy();
    TestBed.resetTestingModule();

    open(saved);
    expect(TestBed.inject(UnsavedWork).hasUnsaved()).toBe(false);
  });

  it('is dirty with a changed height, clean when it goes back, and clean once the sheet is gone', () => {
    open(saved);
    const unsaved = TestBed.inject(UnsavedWork);
    typeHeight('180');
    expect(unsaved.needsConfirmation()).toBe(true);

    typeHeight('175');
    expect(unsaved.hasUnsaved()).toBe(false);

    typeHeight('181');
    expect(unsaved.hasUnsaved()).toBe(true);
    fixture.destroy();
    expect(unsaved.hasUnsaved()).toBe(false);
  });

  it('saves the profile with each activity factor it offers', async () => {
    open(saved);
    const choices = () => {
      el.querySelector<HTMLButtonElement>('app-choice-row > .ui-group button')!.click();
      fixture.detectChanges();
      return el.querySelectorAll<HTMLButtonElement>('app-choice-row li button');
    };
    const offered = choices().length;
    expect(offered).toBe(5);

    for (let index = 0; index < offered; index++) {
      TestBed.resetTestingModule();
      open(saved);
      const choice = choices()[index];
      const factor = choice.textContent!.trim();
      const save = vi.spyOn(TestBed.inject(ProfileRepository), 'save');

      choice.click();
      fixture.detectChanges();
      el.querySelector<HTMLButtonElement>('button[sheetAction]')!.click();

      const result = await save.mock.results[0].value;
      expect(result, factor).toMatchObject({
        status: 'saved',
        profile: { activityFactor: Number(factor.replace(',', '.')) },
      });
    }
  });
});
