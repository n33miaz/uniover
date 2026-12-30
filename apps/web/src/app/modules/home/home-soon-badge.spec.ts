import { TestBed } from '@angular/core/testing';
import { HomeSoonBadge } from './home-soon-badge';

describe('HomeSoonBadge', () => {
  it('creates the component instance', () => {
    const fixture = TestBed.createComponent(HomeSoonBadge);

    expect(fixture.componentInstance).toBeInstanceOf(HomeSoonBadge);
  });

  it('renders the soon label', () => {
    const fixture = TestBed.createComponent(HomeSoonBadge);
    fixture.detectChanges();

    const badge = fixture.nativeElement as HTMLElement;
    const soon = badge.querySelector('span.soon');

    expect(soon).not.toBeNull();
    expect(soon?.textContent?.trim()).toBe('Em Breve');
  });
});
