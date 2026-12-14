import { TestBed } from '@angular/core/testing';
import { screenTips } from '../data/screen-tips';
import { ScreenTipsSheet } from './screen-tips-sheet';

describe('ScreenTipsSheet', () => {
  afterEach(() => TestBed.resetTestingModule());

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
