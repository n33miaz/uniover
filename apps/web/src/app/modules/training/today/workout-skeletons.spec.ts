import { Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { LoadingFrame } from '../../../shared/ui/skeleton/loading-frame';
import {
  LiveSessionSkeleton,
  PickerSettingsSkeleton,
  SessionSummarySkeleton,
  WorkoutDaySkeleton,
} from './workout-skeletons';

function render<T>(component: Type<T>) {
  const fixture = TestBed.createComponent(component);
  fixture.detectChanges();
  const host = fixture.nativeElement as HTMLElement;
  const frame = fixture.debugElement.query(By.directive(LoadingFrame))
    .componentInstance as LoadingFrame;
  const count = (selector: string) => host.querySelectorAll(selector).length;
  const status = () => host.querySelector('[role="status"]')?.textContent?.trim();
  return { host, count, frame, status };
}

describe('WorkoutDaySkeleton', () => {
  it('draws the routine name, four exercise cards and the fixed button', () => {
    const { count, frame, status } = render(WorkoutDaySkeleton);

    expect(frame.label()).toBe('Carregando os exercícios do treino…');
    expect(status()).toBe(frame.label());
    expect(count('.sk-routine-name')).toBe(1);
    expect(count('.sk-cards .sk-exercise')).toBe(4);
    expect(count('.ui-action-bar .sk-go')).toBe(1);
  });
});

describe('LiveSessionSkeleton', () => {
  it('draws the current set, the illustration, two fields and the fixed button', () => {
    const { count, frame, status } = render(LiveSessionSkeleton);

    expect(frame.label()).toBe('Carregando o treino…');
    expect(status()).toBe(frame.label());
    expect(count('.sk-now .sk-name')).toBe(1);
    expect(count('.sk-now .sk-set-title')).toBe(1);
    expect(count('.sk-now .sk-chip')).toBe(1);
    expect(count('.sk-first .sk-art')).toBe(1);
    expect(count('.sk-first .sk-field')).toBe(2);
    expect(count('.ui-action-bar .sk-go')).toBe(1);
  });
});

describe('SessionSummarySkeleton', () => {
  it('draws the title, the seal area, four stats and both buttons', () => {
    const { count, frame, status } = render(SessionSummarySkeleton);

    expect(frame.label()).toBe('Carregando o resumo do treino…');
    expect(status()).toBe(frame.label());
    expect(count('.sk-title')).toBe(1);
    expect(count('.sk-hero .sk-seal')).toBe(1);
    expect(count('.sk-hero .sk-sub')).toBe(1);
    expect(count('.sk-hero .sk-saved')).toBe(1);
    expect(count('.sk-stat')).toBe(4);
    expect(count('.sk-edit')).toBe(1);
    expect(count('.ui-action-bar .sk-go')).toBe(1);
  });
});

describe('PickerSettingsSkeleton', () => {
  it('draws three sections with a heading, a field and two buttons each', () => {
    const { host, count, frame, status } = render(PickerSettingsSkeleton);

    expect(frame.label()).toBe('Carregando as opções da rotina…');
    expect(status()).toBe(frame.label());
    expect(count('.sk-section')).toBe(3);
    for (const section of host.querySelectorAll('.sk-section')) {
      expect(section.querySelectorAll('.sk-heading')).toHaveLength(1);
      expect(section.querySelectorAll('.sk-field')).toHaveLength(1);
      expect(section.querySelectorAll('.sk-button')).toHaveLength(2);
    }
  });
});
