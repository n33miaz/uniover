import { TestBed } from '@angular/core/testing';
import type { TvPhase } from './status-phase';
import {
  STATUS_DOT_FOUR_COLORS,
  STATUS_DOT_THREE_COLORS,
  StatusDot,
  StatusDotLook,
  TV_STATUS_DOT_LOOK,
} from './status-dot';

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

  describe('solid look', () => {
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

    it('is off by default, so today shapes stay', () => {
      expect(TestBed.inject(TV_STATUS_DOT_LOOK).solid).toBe(false);
      expect(render('connecting').querySelector('.spin')).not.toBeNull();
    });

    it.each(phases)('draws %s as one still disc of the same size, with no glyph', (phase) => {
      useLook({ solid: true, colors: STATUS_DOT_THREE_COLORS });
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
      useLook({ solid: true, colors: STATUS_DOT_THREE_COLORS });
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

    it('the four-colour variant only moves the switched-off PC to gray', () => {
      useLook({ solid: true, colors: STATUS_DOT_FOUR_COLORS });

      expect(render('pc-off').querySelector('svg.dot')!.getAttribute('data-color')).toBe('gray');
      expect(render('agent-off').querySelector('svg.dot')!.getAttribute('data-color')).toBe('gray');
      expect(render('offline').querySelector('svg.dot')!.getAttribute('data-color')).toBe('red');
    });
  });

  it('gives connecting and no-reply distinct shapes', () => {
    const connecting = render('connecting').querySelector('svg.dot')!;
    const noReply = render('no-reply').querySelector('svg.dot')!;

    expect(connecting.querySelector('.spin')).not.toBeNull();
    expect(noReply.querySelector('.spin')).toBeNull();
    expect(noReply.querySelectorAll('.glyph')).toHaveLength(2);
  });
});
