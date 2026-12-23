import { Component, DestroyRef, effect, inject, input, untracked } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router } from '@angular/router';
import { filter, map } from 'rxjs';
import { TourCard } from './tour-card';
import { Tour, TourLoaders } from './tour-step';
import { TourService } from './tour.service';

/** Hosts the guided tours in the shell: knows in which area the person is and loads the tour of that area, if any. */
@Component({
  selector: 'app-tour-host',
  imports: [TourCard],
  template: `
    @if (tours.open(); as open) {
      <app-tour-card [open]="open" />
    }
  `,
})
export class TourHost {
  readonly loaders = input.required<TourLoaders>();

  protected readonly tours = inject(TourService);
  private readonly router = inject(Router);
  private readonly url = toSignal(
    this.router.events.pipe(
      filter((event) => event instanceof NavigationEnd),
      map((event) => event.urlAfterRedirects),
    ),
    { initialValue: this.router.url },
  );
  private current: (() => Promise<Tour>) | null = null;

  constructor() {
    effect(() => {
      const area = this.url().split(/[/?#]/)[1] ?? '';
      const loader = this.loaders()[area] ?? null;
      untracked(() => this.arrive(loader, this.tours.arrive(area)));
    });
    inject(DestroyRef).onDestroy(() => {
      this.current = null;
      this.tours.visit(null);
    });
  }

  private arrive(loader: (() => Promise<Tour>) | null, asked: boolean): void {
    // Another screen of the same area: the controls the tour points at are gone.
    this.tours.close();
    if (loader === this.current) return;
    this.current = loader;
    this.tours.visit(null);
    loader?.().then(
      (tour) => {
        if (this.current !== loader) return;
        if (asked) this.tours.request(tour);
        else this.tours.visit(tour);
      },
      // The file did not come (no network): no tour in this visit, and nothing is marked.
      () => undefined,
    );
  }
}
