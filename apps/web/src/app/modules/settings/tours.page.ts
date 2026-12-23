import { Component, computed, effect, inject, untracked } from '@angular/core';
import { RouterLink } from '@angular/router';
import { canUseModule } from '../../core/auth/guest-home';
import { PcAvailability } from '../../core/modules/pc-availability';
import { SessionState } from '../../core/session/session-state';
import { TourService } from '../../shared/ui/tour/tour.service';
import { offeredTours } from './offered-tours';
import { SettingsGlyph } from './settings-glyph';

/** Every guided tour the account can see. A row goes to the area of the tour, which opens there even if already seen. */
@Component({
  selector: 'app-tours-page',
  imports: [RouterLink, SettingsGlyph],
  template: `
    @if (offered().length > 0) {
      <div class="tours ui-stagger">
        <ul class="ui-group ui-rise" aria-describedby="tours-hint">
          @for (tour of offered(); track tour.module) {
            <li>
              <a class="ui-row" [routerLink]="tour.link" (click)="tours.requestIn(tour.area)">
                <span class="ui-tile"><app-settings-glyph [name]="tour.glyph" /></span>
                <span class="ui-row-text">
                  <span class="ui-row-title">{{ tour.title }}</span>
                </span>
                <app-settings-glyph class="chev" name="chevron" />
              </a>
            </li>
          }
        </ul>
        <p id="tours-hint" class="hint ui-rise" i18n="@@tours.hint">Menos de 20 segundos cada.</p>
      </div>
    }
  `,
  styles: `
    :host {
      display: block;
    }
    .tours {
      display: flex;
      flex-direction: column;
      gap: var(--space-3);
      max-width: var(--col-read);
      margin-inline: auto;
    }
    .chev {
      --glyph-size: 20px;
      margin-left: auto;
      color: var(--a-ink3);
    }
    .hint {
      margin: 0;
      padding-inline: var(--space-1);
      color: var(--a-ink2);
      font-size: var(--fs-small);
    }
  `,
})
export class ToursPage {
  protected readonly tours = inject(TourService);
  protected readonly offered = offeredTours();
  private readonly session = inject(SessionState);
  private readonly pc = inject(PcAvailability);
  private readonly canUsePc = computed(() =>
    canUseModule(this.session.role(), this.session.knownPermissions(), 'pc'),
  );

  constructor() {
    // Opened by its address, nobody has asked yet whether the account has a computer.
    effect(() => {
      if (this.canUsePc()) untracked(() => void this.pc.refresh());
    });
  }
}
