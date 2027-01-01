import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { PrefersReducedMotion } from '../../shared/ui/prefers-reduced-motion';
import { AMOUNT, ClimateAir } from './climate-air';
import type { ClimateMode } from './climate-types';

describe('ClimateAir', () => {
  const reduced = signal(false);
  let fixture: ReturnType<typeof TestBed.createComponent<ClimateAir>>;
  const grains = (selector = 'i') => fixture.nativeElement.querySelectorAll(selector).length;
  const mood = () => fixture.nativeElement.getAttribute('data-mood');

  async function set(inputs: {
    mode?: ClimateMode | null;
    strength?: number;
    running?: boolean;
  }): Promise<void> {
    for (const [name, value] of Object.entries(inputs)) fixture.componentRef.setInput(name, value);
    fixture.detectChanges();
    await vi.advanceTimersByTimeAsync(200);
    fixture.detectChanges();
  }

  beforeEach(async () => {
    vi.useFakeTimers();
    reduced.set(false);
    TestBed.configureTestingModule({
      providers: [{ provide: PrefersReducedMotion, useValue: { reduced } }],
    });
    fixture = TestBed.createComponent(ClimateAir);
    await set({ mode: 'cool', strength: 1, running: true });
  });
  afterEach(() => vi.useRealTimers());

  it('never draws more than the amount, and fewer in a weaker wind', async () => {
    expect(AMOUNT).toBeLessThanOrEqual(24);
    expect([grains(), grains('.rest')]).toEqual([AMOUNT, 0]);
    await set({ strength: 0 });
    expect(grains('.rest')).toBeGreaterThan(AMOUNT / 3);
    expect(grains()).toBe(AMOUNT);
  });

  it('changes the way with the mode, one set at a time', async () => {
    expect(mood()).toBe('cool');
    fixture.componentRef.setInput('mode', 'heat');
    fixture.detectChanges();
    expect([mood(), grains()]).toEqual(['cool', AMOUNT]);
    await set({});
    expect([mood(), grains()]).toEqual(['heat', AMOUNT]);
  });

  it('has nothing to draw when it stops, and comes back', async () => {
    await set({ running: false });
    expect(grains()).toBe(0);
    await set({ running: true });
    expect(grains()).toBe(AMOUNT);
  });

  it('draws nothing with reduced motion', async () => {
    reduced.set(true);
    await set({});
    expect(grains()).toBe(0);
  });
});
