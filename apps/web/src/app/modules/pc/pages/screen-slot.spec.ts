import { TestBed } from '@angular/core/testing';
import { ScreenSlotPage } from './screen-slot';

describe('ScreenSlotPage', () => {
  it('claims the full height and renders nothing of its own', () => {
    const fixture = TestBed.createComponent(ScreenSlotPage);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;

    expect(fixture.componentInstance.fillsScreen).toBe(true);
    expect(root.childNodes).toHaveLength(0);
  });
});
