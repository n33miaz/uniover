import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Skeleton } from './skeleton';

@Component({
  imports: [Skeleton],
  template: `
    <div appSkeleton class="existing"></div>
    <span appSkeleton class="inline" role="presentation"></span>
  `,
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

  it('applies the decorative marker to every host element without changing its own semantics', () => {
    const fixture = TestBed.createComponent(Host);
    fixture.detectChanges();
    const hosts = Array.from(
      fixture.nativeElement.querySelectorAll('[appSkeleton]') as NodeListOf<HTMLElement>,
    );

    expect(hosts).toHaveLength(2);
    for (const host of hosts) {
      expect(host.classList.contains('ui-skeleton')).toBe(true);
      expect(host.getAttribute('aria-hidden')).toBe('true');
    }

    expect(hosts[1].classList.contains('inline')).toBe(true);
    expect(hosts[1].getAttribute('role')).toBe('presentation');
  });
});
