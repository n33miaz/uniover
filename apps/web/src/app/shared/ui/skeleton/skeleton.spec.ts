import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Skeleton } from './skeleton';

@Component({
  imports: [Skeleton],
  template: '<div appSkeleton class="existing"></div>',
})
class Host {}

describe('Skeleton', () => {
  function render(): HTMLElement {
    const fixture = TestBed.createComponent(Host);
    fixture.detectChanges();
    return fixture.nativeElement.querySelector('div') as HTMLElement;
  }

  it('adds the skeleton class and hides the host from assistive technology', () => {
    const host = render();

    expect(host.classList.contains('ui-skeleton')).toBe(true);
    expect(host.getAttribute('aria-hidden')).toBe('true');
  });

  it('preserves existing host classes', () => {
    const host = render();

    expect(host.classList.contains('existing')).toBe(true);
    expect(host.classList.contains('ui-skeleton')).toBe(true);
  });
});
