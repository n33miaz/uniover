import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { PrefersReducedMotion } from '../prefers-reduced-motion';
import { TourCard } from './tour-card';
import { Tour, TourStep } from './tour-step';
import { TourService } from './tour.service';

const STEPS: readonly TourStep[] = [
  { id: 'one', anchor: '#control', title: 'First', text: 'About the first.', art: 'tap' },
  { id: 'two', title: 'Second', text: 'About the second.', art: 'swipe' },
];
const TOUR: Tour = { id: 'tv', ready: 'body', steps: STEPS };

describe('TourCard', () => {
  let fixture: ComponentFixture<TourCard>;
  let control: HTMLElement | null;
  let rect: DOMRect;
  const index = signal(0);
  const scrolled = vi.fn();
  const root = () => fixture.nativeElement as HTMLElement;
  const card = () => root().querySelector<HTMLElement>('.card')!;
  const ring = () => root().querySelector<HTMLElement>('.ring');
  const ringBox = () => ['--x', '--y', '--w', '--h'].map((v) => ring()?.style.getPropertyValue(v));
  /** Long enough for the ring to look at its control again. */
  const follow = () => {
    vi.advanceTimersByTime(300);
    fixture.detectChanges();
  };
  const show = (box: DOMRect | null) => {
    if (box) rect = box;
    control = box && document.createElement('button');
    if (control) {
      control.getBoundingClientRect = () => rect;
      control.scrollIntoView = scrolled;
    }
    fixture = TestBed.createComponent(TourCard);
    fixture.componentRef.setInput('open', {
      tour: TOUR,
      account: 'a',
      steps: STEPS,
      opener: null,
    });
    document.body.append(fixture.nativeElement);
    fixture.detectChanges();
    fixture.detectChanges();
  };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('innerWidth', 400);
    vi.stubGlobal('innerHeight', 800);
    index.set(0);
    scrolled.mockClear();
    TestBed.configureTestingModule({
      providers: [
        { provide: PrefersReducedMotion, useValue: { reduced: signal(false) } },
        {
          provide: TourService,
          useValue: { index, anchorOf: (step: TourStep) => (step.anchor ? control : null) },
        },
      ],
    });
  });
  afterEach(() => {
    fixture.destroy();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('puts the ring around the control and the card under one at the top', () => {
    show(new DOMRect(100, 50, 60, 40));
    expect(ringBox()).toEqual(['94px', '44px', '72px', '52px']);
    expect(card().dataset['side']).toBe('below');
    expect(card().style.getPropertyValue('--at')).toBe('96px');
    expect(scrolled).toHaveBeenCalled();
  });

  it('puts the card over a control at the bottom without covering it', () => {
    show(new DOMRect(100, 700, 60, 40));
    expect(card().dataset['side']).toBe('above');
    // From the bottom of the screen to the top of the ring.
    expect(card().style.getPropertyValue('--at')).toBe('106px');
  });

  it('keeps the card in line with its control', () => {
    show(new DOMRect(300, 50, 60, 40));
    expect(card().style.getPropertyValue('--mid')).toBe('330px');
  });

  it('keeps the ring inside the screen', () => {
    show(new DOMRect(0, 0, 400, 800));
    expect(ringBox()).toEqual(['4px', '4px', '392px', '792px']);
  });

  it('follows a control that moves and a screen that changes size', () => {
    show(new DOMRect(100, 390, 60, 40));
    expect(card().dataset['side']).toBe('above');
    vi.stubGlobal('innerHeight', 1200);
    follow();
    expect(card().dataset['side']).toBe('below');
    rect = new DOMRect(100, 1100, 60, 40);
    follow();
    expect(ringBox()[1]).toBe('1094px');
    expect(card().dataset['side']).toBe('above');
  });

  it('centres the card with the screen dimmed when there is no control to point at', () => {
    show(null);
    expect(ring()).toBeNull();
    expect(card().dataset['side']).toBeUndefined();
    expect(root().querySelector('dialog')!.classList.contains('dim')).toBe(true);
  });

  it('centres the card when the control leaves in the middle of the step', () => {
    show(new DOMRect(100, 50, 60, 40));
    control = null;
    follow();
    expect(ring()).toBeNull();
    expect(card().textContent).toContain('About the first.');
  });
});
