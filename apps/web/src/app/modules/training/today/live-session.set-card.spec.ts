import { TestBed } from '@angular/core/testing';
import { UnsavedWork } from '../../../core/pwa/unsaved-work';
import type { SetCardDefaults } from './set-card-defaults';
import { EMPTY_FIELDS } from './set-draft';
import {
  defaultsOf,
  fixture,
  focusOf,
  open,
  setupLiveSession,
  stubs,
  view,
} from './live-session-test-kit';

describe('LiveSession', () => {
  setupLiveSession();

  describe('set card', () => {
    const apply = (defaults: SetCardDefaults | null) => {
      stubs.live.defaults.set(defaults);
      fixture.detectChanges();
    };
    const type = (weightKg: number) => {
      view.draft.set({ ...view.draft(), weightKg });
      fixture.detectChanges();
    };

    it('starts empty, then takes the defaults and refills an untouched card', () => {
      open();
      expect(view.draft()).toEqual(EMPTY_FIELDS);
      expect(view.extrasKey()).toBe('');
      apply(defaultsOf());
      expect(view.draft().weightKg).toBe(40);
      expect(view.extrasKey()).toBe('supino#1#0');
      apply(defaultsOf({ fill: 'b', fields: { ...EMPTY_FIELDS, weightKg: 45 } }));
      expect(view.draft().weightKg).toBe(45);
    });

    it('keeps typed values when the history arrives late, and resets on a new set', () => {
      open();
      apply(defaultsOf());
      type(50);
      apply(defaultsOf({ fill: 'b', fields: { ...EMPTY_FIELDS, weightKg: 45 } }));
      expect(view.draft().weightKg).toBe(50);
      apply(defaultsOf({ key: 'supino#2#1', setCount: 1 }));
      expect(view.draft().weightKg).toBe(40);
    });

    it('keeps typed values when a set is deleted, and refills an untouched card', () => {
      open();
      apply(defaultsOf({ key: 'k2', setCount: 2 }));
      type(50);
      apply(defaultsOf({ key: 'k1', setCount: 1 }));
      expect(view.draft().weightKg).toBe(50);

      apply(defaultsOf({ key: 'k3', setCount: 3 }));
      apply(defaultsOf({ key: 'k2', setCount: 2, fields: { ...EMPTY_FIELDS, weightKg: 30 } }));
      expect(view.draft().weightKg).toBe(30);
    });

    it('holds the reload as unsaved form only for typed values on a visible card', () => {
      open();
      const unsaved = TestBed.inject(UnsavedWork);
      type(10);
      expect(unsaved.needsConfirmation()).toBe(false);
      apply(defaultsOf());
      expect(unsaved.needsConfirmation()).toBe(false);
      type(50);
      expect(unsaved.needsConfirmation()).toBe(true);
      type(40);
      expect(unsaved.needsConfirmation()).toBe(false);
      type(50);
      apply(null);
      expect(unsaved.needsConfirmation()).toBe(false);
    });

    it('clears the field error when the card changes, and toggles warmup', () => {
      open();
      stubs.live.issue.set('reps');
      view.setWarmup(true);
      fixture.detectChanges();
      expect(view.draft().warmup).toBe(true);
      expect(stubs.live.issue()).toBeNull();
    });
  });

  describe('the bars of the sets', () => {
    it('has one per planned set, filled up to the one before the current', () => {
      stubs.live.focus.set(focusOf({ setNumber: 3, targetSets: 4 }));
      open();
      expect(view.steps()).toEqual([true, true, false, false]);
    });

    it('has none without a goal, or past it', () => {
      stubs.live.focus.set(focusOf({ setNumber: 1, targetSets: null, extra: true }));
      open();
      expect(view.steps()).toEqual([]);
      stubs.live.focus.set(focusOf({ setNumber: 5, targetSets: 4, extra: true }));
      expect(view.steps()).toEqual([]);
      stubs.live.focus.set(null);
      expect(view.steps()).toEqual([]);
    });
  });
});
