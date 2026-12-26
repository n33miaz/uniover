import { TestBed } from '@angular/core/testing';
import { screenTips } from '../data/screen-tips';
import { SCREEN_TIP_ICONS, ScreenTipsSheet } from './screen-tips-sheet';

describe('ScreenTipsSheet', () => {
  afterEach(() => TestBed.resetTestingModule());

  it.each(['direct', 'pad'] as const)('gives each gesture of %s a drawing of its own', (mode) => {
    // The empty part of the touchpad is the same gesture as moving the pointer, so it keeps its drawing.
    const tips = screenTips(mode, true).filter(({ result }) => !result.startsWith('Também'));
    const drawings = tips.map(({ icon }) => SCREEN_TIP_ICONS[icon]);
    expect(new Set(drawings).size).toBe(drawings.length);
  });

  it('has the grabber of the other sheets', () => {
    const fixture = TestBed.createComponent(ScreenTipsSheet);
    fixture.componentRef.setInput('tips', screenTips('pad', true));
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    expect(root.querySelector('dialog > .grabber')?.getAttribute('aria-hidden')).toBe('true');
  });

  it('keeps Escape inside the sheet, so it does not also leave the full screen behind it', () => {
    const fixture = TestBed.createComponent(ScreenTipsSheet);
    fixture.componentRef.setInput('tips', screenTips('pad', true));
    fixture.detectChanges();
    const dialog = (fixture.nativeElement as HTMLElement).querySelector('dialog')!;
    const reached = vi.fn();
    document.addEventListener('keydown', reached);
    try {
      dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    } finally {
      document.removeEventListener('keydown', reached);
    }
    expect(reached).not.toHaveBeenCalled();
  });
});
