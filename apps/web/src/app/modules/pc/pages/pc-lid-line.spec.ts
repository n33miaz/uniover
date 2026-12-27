import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { PcAvailability } from '../../../core/modules/pc-availability';
import { PcStore } from '../data/pc-store';
import { createFakePcStore } from '../pc-test-kit';
import { PcLidLine } from './pc-lid-line';

describe('PcLidLine', () => {
  it('asks nothing and takes no choice until the PC can be asked, then reads it', async () => {
    const store = createFakePcStore();
    store.phase.set('offline');
    TestBed.configureTestingModule({
      providers: [
        { provide: PcStore, useValue: store },
        { provide: PcAvailability, useValue: { inUse: signal('desk') } },
      ],
    });
    const fixture = TestBed.createComponent(PcLidLine);
    const inputs = () => [
      ...(fixture.nativeElement as HTMLElement).querySelectorAll<HTMLInputElement>('input'),
    ];
    fixture.detectChanges();
    await fixture.whenStable();

    expect(store.lid).not.toHaveBeenCalled();
    expect(inputs().every((input) => input.disabled)).toBe(true);

    store.phase.set('ready');
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(store.lid.mock.calls).toEqual([[]]);
    expect(inputs().some((input) => input.disabled)).toBe(false);
  });
});
