import { TestBed } from '@angular/core/testing';
import { BRAND_MARK } from './brand-mark';
import {
  BRAND_CUTOUT,
  BRAND_GEAR_TURN,
  BRAND_HEADER_ICON_SIZE,
  BRAND_MARK_PATHS,
  BRAND_STATE_MOTION,
  brandStateOfTone,
  updateArrowPaths,
} from './brand-state';

describe('brand state geometry and tokens', () => {
  it('maps every home tone to its brand state', () => {
    expect(brandStateOfTone('ok')).toBe('connected');
    expect(brandStateOfTone('warn')).toBe('error');
    expect(brandStateOfTone('connecting')).toBe('unknown');
    expect(brandStateOfTone(null)).toBe('unknown');
    expect(brandStateOfTone(undefined)).toBe('unknown');
  });

  it('creates two clockwise SVG arrows with arc and head paths', () => {
    const arrows = updateArrowPaths();

    expect(arrows).toHaveLength(2);
    for (const arrow of arrows) {
      expect(arrow.arc).toMatch(/^M-?\d+\.\d{2} -?\d+\.\d{2}A72 72 0 0 1 -?\d+\.\d{2} -?\d+\.\d{2}$/);
      expect(arrow.head).toMatch(/^M-?\d+\.\d{2} -?\d+\.\d{2}L-?\d+\.\d{2} -?\d+\.\d{2}L-?\d+\.\d{2} -?\d+\.\d{2}Z$/);
    }
    expect(arrows[0].arc).toBe('M472.00 400.00A72 72 0 0 1 353.72 455.16');
    expect(arrows[1].arc).toBe('M328.00 400.00A72 72 0 0 1 446.28 344.84');
  });

  it('provides the default motion token values through dependency injection', () => {
    expect(TestBed.inject(BRAND_STATE_MOTION)).toEqual({
      fadeMs: 320,
      spinMs: 2200,
      turnMs: 480,
      glowInMs: 140,
      glowOutMs: 900,
    });
  });

  it('exports the brand geometry and header constants', () => {
    expect(BRAND_CUTOUT).toEqual({
      x: 400,
      y: 400,
      radius: 136,
      arrowRadius: 72,
      arrowStroke: 25.6,
      arrowSweep: 130,
      arrowHeadLength: 36.8,
      arrowHeadHalf: 27.2,
      arrowHeadStroke: 7.2,
    });
    expect(BRAND_GEAR_TURN).toEqual({ hoverDeg: 45, tapDeg: 90 });
    expect(BRAND_MARK_PATHS).toEqual([BRAND_MARK.leftWave, BRAND_MARK.rightWave]);
    expect(BRAND_HEADER_ICON_SIZE).toBe('24px');
  });
});
