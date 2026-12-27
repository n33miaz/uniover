import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { SessionState } from '../../../core/session/session-state';
import { TourService } from '../../../shared/ui/tour/tour.service';
import { TvHelpGuides } from '../data/tv-help-guides';
import { TvHelp } from './tv-help';

describe('TvHelp', () => {
  it('puts the admin mark only on the guides that only the admin gets', async () => {
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: SessionState, useValue: { role: signal('owner') } },
        { provide: TourService, useValue: { unfinished: () => false } },
        {
          provide: TvHelpGuides,
          useValue: {
            list: signal([
              { route: '/everyone', label: 'Everyone' },
              { route: '/admin', label: 'Only the admin', admin: true },
            ]),
            hasTour: () => true,
          },
        },
      ],
    });
    const fixture = TestBed.createComponent(TvHelp);
    await fixture.whenStable();
    const rows = [...(fixture.nativeElement as HTMLElement).querySelectorAll('.ui-row')];
    expect(rows).toHaveLength(3);
    expect(
      rows
        .filter((row) => row.textContent?.includes('só o administrador vê'))
        .map((row) => row.getAttribute('href')),
    ).toEqual(['/admin']);
  });
});
