import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { TrainingRouteSkeleton } from './training-route-skeleton';

@Component({
  imports: [TrainingRouteSkeleton],
  template: '<div class="bs-body bs-route-content" appTrainingRouteSkeleton></div>',
})
class Host {}

describe('TrainingRouteSkeleton', () => {
  it('draws every training route section directly inside its own host element', () => {
    const fixture = TestBed.createComponent(Host);
    fixture.detectChanges();

    const host = (fixture.nativeElement as HTMLElement).firstElementChild!;
    expect(host.tagName).toBe('DIV');
    expect(host.classList.contains('bs-body')).toBe(true);
    expect(host.classList.contains('bs-route-content')).toBe(true);
    expect(Array.from(host.children).map((section) => section.className)).toEqual([
      'bs-route-head',
      'bs-route-hero',
      'bs-route-strip',
      'bs-route-panel',
      'bs-route-grid',
      'bs-route-list',
      'bs-route-about',
      'bs-route-scrim',
      'bs-route-sheet',
      'bs-route-assess',
      'bs-route-routines',
    ]);
  });
});
