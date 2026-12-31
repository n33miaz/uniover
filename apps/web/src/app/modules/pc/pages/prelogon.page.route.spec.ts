import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { PcAvailability } from '../../../core/modules/pc-availability';
import { PcStore } from '../data/pc-store';
import { createFakePcStore } from '../pc-test-kit';
import { PC_ROUTES } from '../pc.routes';
import { PrelogonApi } from './prelogon.page-api';

describe('address of the page before the first sign-in', () => {
  async function open(url: string) {
    TestBed.configureTestingModule({
      providers: [
        provideRouter([{ path: 'pc', children: PC_ROUTES }]),
        { provide: PcStore, useValue: createFakePcStore() },
        {
          provide: PcAvailability,
          useValue: { status: () => null, inUse: () => null, refresh: () => Promise.resolve(true) },
        },
        {
          provide: PrelogonApi,
          useValue: {
            own: () => Promise.resolve(null),
            available: () => Promise.resolve(false),
          },
        },
      ],
    });
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl(url);
    return harness;
  }

  it('is the PC address with the computer named, outside the remote', async () => {
    const harness = await open('/pc?entrada=a1');
    expect(harness.routeNativeElement?.tagName.toLowerCase()).toBe('app-pc-prelogon-page');

    await TestBed.inject(Router).navigateByUrl('/pc');
    harness.detectChanges();
    expect(harness.routeNativeElement?.tagName.toLowerCase()).toBe('app-pc-page');
  });

  it.each(['/pc', '/pc?entrada=', '/pc?teclado=1'])('%s stays the remote', async (url) => {
    const harness = await open(url);
    expect(harness.routeNativeElement?.tagName.toLowerCase()).toBe('app-pc-page');
  });
});
