import type { ScreenMonitor } from '../data/screen-viewer';
import {
  arrangementChanged,
  chooseMonitor,
  closingPhase,
  expectedFrameSize,
  refusalText,
} from './screen-page-helpers';

const A: ScreenMonitor = { id: 0, primary: false, width: 1920, height: 1080 };
const B: ScreenMonitor = { id: 1, primary: true, width: 2560, height: 1440 };

describe('screen page helpers', () => {
  it('refuses only for refusal causes', () => {
    for (const cause of [
      'forbidden',
      'device-denied',
      'device-pending',
      'device-unknown',
    ] as const) {
      expect(refusalText(cause)).toEqual(expect.any(String));
    }
    expect(refusalText('direct-lost')).toBeNull();
    expect(refusalText(null)).toBeNull();
  });

  it('says in the same words, in the two refusals that asking again can solve, that the area is the button', () => {
    for (const cause of ['device-denied', 'device-unknown'] as const) {
      expect(refusalText(cause)).toMatch(/oque na tela para tentar de novo\.$/);
    }
  });

  it('maps the view state to the closing phase', () => {
    expect(closingPhase('locked')).toBe('locked');
    expect(closingPhase('stopped')).toBe('stopped');
    expect(closingPhase('ok')).toBe('failed');
  });

  it('caps the frame width at the monitor and keeps the aspect ratio', () => {
    expect(expectedFrameSize(960, A)).toEqual({ width: 960, height: 540 });
    expect(expectedFrameSize(4000, A)).toEqual({ width: 1920, height: 1080 });
    expect(expectedFrameSize(1, A)).toEqual({ width: 1, height: 1 });
  });

  it('chooses the selected, then the primary, then the first monitor', () => {
    expect(chooseMonitor([A, B], 0)).toBe(A);
    expect(chooseMonitor([A, B], 9)).toBe(B);
    expect(chooseMonitor([A, B], null)).toBe(B);
    expect(chooseMonitor([A], null)).toBe(A);
  });

  it('detects a changed arrangement', () => {
    const same = { gone: false, beforeLayout: 1, layout: 1, before: A, chosen: A };
    expect(arrangementChanged(same)).toBe(false);
    expect(arrangementChanged({ ...same, gone: true })).toBe(true);
    expect(arrangementChanged({ ...same, layout: 2 })).toBe(true);
    expect(arrangementChanged({ ...same, before: null })).toBe(true);
    expect(arrangementChanged({ ...same, chosen: B })).toBe(true);
    expect(arrangementChanged({ ...same, chosen: { ...A, height: 1200 } })).toBe(true);
    expect(arrangementChanged({ ...same, chosen: { ...A, width: 1280 } })).toBe(true);
  });
});
