import { Type } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';

import { LoadingFrame } from '../../../shared/ui/skeleton/loading-frame';
import { FoodDiarySkeleton, FoodSearchSkeleton } from './food-diary-skeleton';

function render<T>(component: Type<T>): ComponentFixture<T> {
  const fixture = TestBed.createComponent(component);
  fixture.detectChanges();
  return fixture;
}

function frameLabel(fixture: ComponentFixture<unknown>): string {
  const frame = fixture.debugElement.query(By.directive(LoadingFrame));
  return (frame.componentInstance as LoadingFrame).label();
}

function elements(fixture: ComponentFixture<unknown>, selector: string): HTMLElement[] {
  return Array.from((fixture.nativeElement as HTMLElement).querySelectorAll<HTMLElement>(selector));
}

/** Every placeholder shape must carry its own `sk-` class. */
function expectPrefixedPlaceholders(fixture: ComponentFixture<unknown>, count: number): void {
  const placeholders = elements(fixture, '[appSkeleton]');

  expect(placeholders).toHaveLength(count);
  for (const placeholder of placeholders) {
    expect(Array.from(placeholder.classList).some((name) => name.startsWith('sk-'))).toBe(true);
  }
}

describe('FoodDiarySkeleton', () => {
  it('omits the day card by default', () => {
    const fixture = render(FoodDiarySkeleton);

    expect(fixture.componentInstance.page()).toBe(false);
    expect(elements(fixture, '.sk-day-card')).toHaveLength(0);
    expectPrefixedPlaceholders(fixture, 2);
  });

  it('draws the day card while the page does not exist yet', () => {
    const fixture = render(FoodDiarySkeleton);
    fixture.componentRef.setInput('page', true);
    fixture.detectChanges();

    expect(elements(fixture, '.sk-day-card')).toHaveLength(1);
    expectPrefixedPlaceholders(fixture, 3);
  });

  it.each([false, true])('draws the editor card when page is %s', (page) => {
    const fixture = render(FoodDiarySkeleton);
    fixture.componentRef.setInput('page', page);
    fixture.detectChanges();

    expect(elements(fixture, '.sk-editor')).toHaveLength(1);
    expect(elements(fixture, '.sk-editor > .sk-kcal')).toHaveLength(1);
    expect(elements(fixture, '.sk-editor > .sk-go')).toHaveLength(1);
  });

  it('passes its label to the loading frame', () => {
    const fixture = render(FoodDiarySkeleton);

    expect(frameLabel(fixture)).toBe('Carregando lançamentos…');
  });
});

describe('FoodSearchSkeleton', () => {
  it('passes its label to the loading frame', () => {
    const fixture = render(FoodSearchSkeleton);

    expect(frameLabel(fixture)).toBe('Buscando…');
  });

  it('draws three result rows', () => {
    const fixture = render(FoodSearchSkeleton);

    expect(elements(fixture, '.sk-results > .sk-result')).toHaveLength(3);
    expectPrefixedPlaceholders(fixture, 3);
  });
});
