import {
  Component,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  inject,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { problemOf } from '../../core/auth/api-problem';
import { ClockService } from '../../core/time/clock.service';
import { untilText } from '../../shared/ui/received-from';
import { FamilyApi, familyError, type Invite } from './family-api';
import { focusAfterRow } from './family-motion';

/** The part of the address of "Família" that opens it at this group. */
export const LINKS = 'links';

/** For how long who uses the link stays, in words. */
function lengthName(length: string | null): string {
  const [choice, value] = (length ?? '').split(':');
  switch (choice) {
    case 'hours':
      return value === '1'
        ? $localize`:@@family.link.hour:1 hora`
        : $localize`:@@family.link.hours:${value}:hours: horas`;
    case 'day':
      return $localize`:@@family.length.day:1 dia`;
    case 'weekend':
      return $localize`:@@family.length.weekend:Fim de semana`;
    case 'week':
      return $localize`:@@family.length.week:1 semana`;
    case 'month':
      return $localize`:@@family.length.month:1 mês`;
    case 'date':
      return $localize`:@@family.link.date:Até ${value.split('-').reverse().join('/')}:day:`;
    default:
      return $localize`:@@family.length.forever:Para sempre`;
  }
}

/** "Links esperando": the ones nobody used yet, for who holds the family. The secret was shown once and is never here. */
@Component({
  selector: 'app-family-links',
  template: `
    @if (rows().length > 0) {
      <section class="group ui-collapse" [animate.leave]="'leaving'">
        <div class="ui-collapse-inner">
          <div class="group-body">
            <h2 #heading class="ui-section-label" tabindex="-1" i18n="@@family.links">
              Links esperando
            </h2>
            @if (error(); as error) {
              <p class="ui-notice bad" role="alert">{{ error }}</p>
            }
            <ul class="ui-group">
              @for (link of rows(); track link.id) {
                <li [attr.data-row]="link.id" [animate.leave]="'ui-collapse leaving'">
                  <div class="ui-collapse-inner">
                    <div class="ui-row waiting">
                      <span class="ui-row-text" [id]="'family-link-' + link.id">
                        <span class="ui-row-title">{{ link.kind }}</span>&ngsp;
                        <span class="ui-row-sub">{{ link.length }}</span>&ngsp;
                        <span class="ui-row-sub" i18n="@@family.link.until"
                          >Vale {{ link.until }}</span
                        >
                      </span>
                      <button
                        type="button"
                        class="ui-btn"
                        [disabled]="busy()"
                        [attr.aria-describedby]="'family-link-' + link.id"
                        (click)="cancel(link.id)"
                        i18n="@@family.link.cancel"
                      >
                        Cancelar
                      </button>
                    </div>
                  </div>
                </li>
              }
            </ul>
          </div>
        </div>
      </section>
    }
  `,
  styleUrl: './family.css',
})
export class FamilyLinks {
  private readonly api = inject(FamilyApi);
  private readonly now = inject(ClockService).now;
  private readonly injector = inject(Injector);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly heading = viewChild<ElementRef<HTMLElement>>('heading');
  private readonly links = signal<readonly Invite[]>([]);

  /** A link was used before it was cancelled: there is one more person. */
  readonly used = output<void>();

  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly rows = computed(() =>
    this.links()
      .filter(({ expiresAt }) => new Date(expiresAt) > this.now())
      .map(({ id, kind, length, expiresAt }) => ({
        id,
        kind:
          kind === 'guest'
            ? $localize`:@@family.kind.guest:Convidado`
            : $localize`:@@family.kind.family:Família`,
        length: lengthName(length),
        until: untilText(expiresAt, this.now()).toLowerCase(),
      })),
  );

  constructor() {
    void this.load(inject(ActivatedRoute).snapshot.fragment === LINKS);
  }

  private async load(focus: boolean): Promise<void> {
    try {
      this.links.set(await this.api.invites());
    } catch {
      // The rest of the screen does not depend on the links.
      return;
    }
    if (focus) {
      afterNextRender(() => this.heading()?.nativeElement.focus(), { injector: this.injector });
    }
  }

  protected async cancel(id: string): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.error.set(null);
    try {
      await this.api.revokeInvite(id).catch((error: unknown) => {
        // Used or gone meanwhile: it waits for nobody any more.
        const status = problemOf(error)?.status;
        if (status !== 404 && status !== 410) throw error;
        this.used.emit();
      });
      const focusNext = focusAfterRow(this.host, id, this.injector);
      this.links.update((links) => links.filter((link) => link.id !== id));
      focusNext();
    } catch (error) {
      this.error.set(familyError(error));
    } finally {
      this.busy.set(false);
    }
  }
}
