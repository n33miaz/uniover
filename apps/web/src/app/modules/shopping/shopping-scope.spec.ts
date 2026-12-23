import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { ShoppingActions } from './shopping-actions';
import { ShoppingScope } from './shopping-scope';
import { ShoppingSession } from './shopping-session';

@Component({ selector: 'app-details-probe', template: '<span class="probe"></span>' })
class DetailsProbe {}

/** Opens the routed details probe inside the scope, over a session that holds the given store. */
async function openDetails(store: unknown = null): Promise<RouterTestingHarness> {
  TestBed.configureTestingModule({
    providers: [
      provideRouter([
        {
          path: '',
          component: ShoppingScope,
          children: [{ path: 'detalhes', component: DetailsProbe }],
        },
      ]),
    ],
  });
  TestBed.overrideComponent(ShoppingScope, {
    set: {
      providers: [
        {
          provide: ShoppingSession,
          useValue: {
            store: signal(store),
            failed: signal(store === null),
            retry: () => undefined,
          },
        },
        { provide: ShoppingActions, useValue: {} },
      ],
    },
  });

  return RouterTestingHarness.create('/detalhes');
}

describe('ShoppingScope', () => {
  it('keeps the routed screens in place when the device storage did not open, so Detalhes still works', async () => {
    const harness = await openDetails();

    expect((harness.routeNativeElement as HTMLElement).querySelector('.probe')).not.toBeNull();
  });

  it('shows the sync notice as an alert and dismisses it without removing the routed screen', async () => {
    const notice = signal<string | null>('refused');
    const harness = await openDetails({
      state: signal('synced'),
      pendingCount: signal(0),
      notice,
    });
    const element = harness.routeNativeElement as HTMLElement;
    const probe = element.querySelector('.probe');
    const alert = element.querySelector('[role="alert"]');

    expect(alert?.textContent).toContain('Uma mudança não foi aceita');
    expect(probe).not.toBeNull();

    alert?.querySelector('button')?.click();
    await harness.fixture.whenStable();

    expect(notice()).toBeNull();
    expect(element.querySelector('[role="alert"]')).toBeNull();
    expect(element.querySelector('.probe')).toBe(probe);
  });
});
