import { TestBed } from '@angular/core/testing';
import type { TvPhase } from './status-phase';
import {
  STATUS_DOT_THREE_COLORS,
  StatusDot,
  StatusDotLook,
  TV_STATUS_DOT_LOOK,
} from './status-dot';

describe('StatusDot', () => {
  const phases: TvPhase[] = [
    'connected',
    'sleeping',
    'connecting',
    'no-reply',
    'agent-off',
    'pc-off',
    'offline',
    'attention',
  ];

  function useLook(look: StatusDotLook) {
    TestBed.configureTestingModule({
      providers: [{ provide: TV_STATUS_DOT_LOOK, useValue: look }],
    });
  }

  function render(phase: TvPhase) {
    const fixture = TestBed.createComponent(StatusDot);
    fixture.componentRef.setInput('phase', phase);
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  it.each(phases)('marks the decorative status graphic as %s', (phase) => {
    const root = render(phase);
    const svg = root.querySelector<SVGElement>('svg.dot')!;

    expect(svg.getAttribute('data-phase')).toBe(phase);
    expect(svg.getAttribute('aria-hidden')).toBe('true');
    expect(svg.getAttribute('focusable')).toBe('false');
    expect(svg.children.length).toBeGreaterThan(0);
  });

  describe('solid look', () => {
    it('is the default, with the three colours', () => {
      expect(TestBed.inject(TV_STATUS_DOT_LOOK)).toEqual({
        solid: true,
        colors: STATUS_DOT_THREE_COLORS,
      });
    });

    it.each(phases)('draws %s as one still disc of the same size, with no glyph', (phase) => {
      const root = render(phase);
      const svg = root.querySelector<SVGElement>('svg.dot')!;

      expect(svg.getAttribute('data-phase')).toBe(phase);
      expect(svg.children).toHaveLength(1);
      const disc = svg.querySelector('circle.fill')!;
      expect([disc.getAttribute('cx'), disc.getAttribute('cy'), disc.getAttribute('r')]).toEqual([
        '12',
        '12',
        '8',
      ]);
      expect(svg.querySelector('.spin, .ring, .glyph, .glyph-own')).toBeNull();
      expect(root.querySelector('app-pc-off-icon')).toBeNull();
    });

    it('groups the phases into three colours', () => {
      const colors = Object.fromEntries(
        phases.map((phase) => [
          phase,
          render(phase).querySelector('svg.dot')!.getAttribute('data-color'),
        ]),
      );

      expect(colors).toEqual({
        connected: 'green',
        sleeping: 'green',
        connecting: 'green',
        'no-reply': 'yellow',
        'agent-off': 'red',
        'pc-off': 'red',
        offline: 'red',
        attention: 'red',
      });
    });
  });

  describe('shaped look', () => {
    beforeEach(() => useLook({ solid: false, colors: STATUS_DOT_THREE_COLORS }));

    it('uses the sleeping monitor for the PC-off phase instead of the regular dot', () => {
      const root = render('pc-off');

      expect(root.querySelector('app-pc-off-icon[data-phase="pc-off"]')).not.toBeNull();
      expect(root.querySelector('svg.dot')).toBeNull();
    });

    it('gives connecting and no-reply distinct shapes', () => {
      const connecting = render('connecting').querySelector('svg.dot')!;
      const noReply = render('no-reply').querySelector('svg.dot')!;

      expect(connecting.querySelector('.spin')).not.toBeNull();
      expect(noReply.querySelector('.spin')).toBeNull();
      expect(noReply.querySelectorAll('.glyph')).toHaveLength(2);
    });

    it('replaces the drawing when one dot moves between the SVG and PC-off phases', () => {
      const fixture = TestBed.createComponent(StatusDot);
      const root = fixture.nativeElement as HTMLElement;
      const show = (phase: TvPhase) => {
        fixture.componentRef.setInput('phase', phase);
        fixture.detectChanges();
      };

      show('connecting');
      expect(root.querySelector('svg.dot[data-phase="connecting"] .spin')).not.toBeNull();
      expect(root.querySelector('app-pc-off-icon')).toBeNull();

      show('pc-off');
      expect(root.querySelector('app-pc-off-icon[data-phase="pc-off"]')).not.toBeNull();
      expect(root.querySelector('svg.dot')).toBeNull();

      show('no-reply');
      expect(root.querySelector('app-pc-off-icon')).toBeNull();
      const svg = root.querySelector('svg.dot')!;
      expect(svg.getAttribute('data-phase')).toBe('no-reply');
      expect(svg.querySelectorAll('.glyph')).toHaveLength(2);
      expect(svg.querySelector('.spin')).toBeNull();
    });
  });
});
