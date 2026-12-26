import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { PcSharing } from '../data/pc-sharing';
import { PcStore } from '../data/pc-store';
import { createFakePcStore } from '../pc-test-kit';
import { PowerAddressPage } from './power-address.page';

describe('PowerAddressPage', () => {
  function open(power = true) {
    TestBed.configureTestingModule({
      providers: [provideRouter([]), { provide: PcStore, useValue: createFakePcStore() }],
    });
    vi.spyOn(TestBed.inject(PcSharing), 'can').mockImplementation(
      (scope) => scope !== 'power' || power,
    );
    const fixture = TestBed.createComponent(PowerAddressPage);
    fixture.detectChanges();
    return { fixture, root: fixture.nativeElement as HTMLElement };
  }

  it('opens the power window at once, and closing it leads to the remote', async () => {
    const { fixture, root } = open();
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
    await fixture.whenStable();
    const dialog = root.querySelector('app-power-window dialog')!;
    expect(dialog.hasAttribute('open')).toBe(true);
    expect(dialog.getAttribute('aria-label')).toBe('Energia do PC');
    dialog.dispatchEvent(new Event('cancel', { cancelable: true }));
    expect(navigate).toHaveBeenCalledExactlyOnceWith('/pc', { replaceUrl: true });
  });

  it('has no window on a shared PC without the power', () => {
    expect(open(false).root.querySelector('app-power-window')).toBeNull();
  });
});
