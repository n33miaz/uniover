import { TestBed } from '@angular/core/testing';
import type { TvPhase } from '../data/tv-status';
import { StatusDot } from './status-dot';

describe('StatusDot', () => {
  function render(phase: TvPhase) {
    const fixture = TestBed.createComponent(StatusDot);
    fixture.componentRef.setInput('phase', phase);
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  it.each<TvPhase>([
    'connected',
    'sleeping',
    'connecting',
    'no-reply',
    'agent-off',
    'offline',
    'attention',
  ])('marks the decorative status graphic as %s', (phase) => {
    const root = render(phase);
    const svg = root.querySelector<SVGElement>('svg.dot')!;

    expect(svg.getAttribute('data-phase')).toBe(phase);
    expect(svg.getAttribute('aria-hidden')).toBe('true');
    expect(svg.getAttribute('focusable')).toBe('false');
    expect(svg.children.length).toBeGreaterThan(0);
  });

  it('uses the sleeping monitor for the PC-off phase instead of the regular dot', () => {
    const root = render('pc-off');

    expect(root.querySelector('app-pc-off-icon[data-phase="pc-off"]')).not.toBeNull();
    expect(root.querySelector('svg.dot')).toBeNull();
  });

  it('gives connecting and no-reply distinct shapes', () => {
    const connecting = render('connecting').querySelector('svg.dot')!;
    const noReply = render('no-reply').querySelector('svg.dot')!;

    expect(connecting.querySelector('.pulse')).not.toBeNull();
    expect(noReply.querySelector('.pulse')).toBeNull();
    expect(noReply.querySelectorAll('.glyph')).toHaveLength(2);
  });
});
