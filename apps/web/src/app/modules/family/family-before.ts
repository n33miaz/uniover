import { Component, ElementRef, Injector, computed, inject, signal } from '@angular/core';
import { ClockService } from '../../core/time/clock.service';
import { untilText } from '../../shared/ui/received-from';
import { familyError } from './family-api';
import { FamilyAsk } from './family-ask';
import {
  FamilyBeforeApi,
  JOINED,
  type OldLink,
  type OldPerson,
  type OldUse,
  type PcOption,
} from './family-before-api';
import { focusAfterRow } from './family-motion';

/**
 * "De antes": who uses something of the account by the old ways, the list that the account entered by an old link, and the old
 * links that still wait. It is read apart, so it never holds the rest of the screen.
 */
@Component({
  selector: 'app-family-before',
  imports: [FamilyAsk],
  template: `
    @if (rows().length > 0 || waiting().length > 0) {
      <section class="group ui-collapse" [animate.leave]="'leaving'">
        <div class="ui-collapse-inner">
          <div class="group-body">
            <h2 class="ui-section-label" i18n="@@family.before">De antes</h2>
            @if (error(); as error) {
              <p class="ui-notice bad" role="alert">{{ error }}</p>
            }
            <ul class="ui-group">
              @for (person of rows(); track person.id) {
                <li [attr.data-row]="person.id" [animate.leave]="'ui-collapse leaving'">
                  <div class="ui-collapse-inner">
                    <div class="ui-row">
                      <span class="ui-row-text" [id]="'family-before-' + person.id">
                        <span class="ui-row-title">{{ person.name }}</span>&ngsp;
                        @for (use of person.uses; track use.id) {
                          <span class="ui-row-sub">{{ use.name }}</span>&ngsp;
                        }
                      </span>
                      @if (asking() !== person.id) {
                        <button
                          type="button"
                          class="ui-btn"
                          [disabled]="busy()"
                          [attr.aria-describedby]="'family-before-' + person.id"
                          (click)="asking.set(person.id)"
                        >
                          {{ person.action }}
                        </button>
                      }
                    </div>
                    @for (use of person.uses; track use.id) {
                      @if (use.options?.length) {
                        <div class="end">
                          <span [id]="'family-options-' + person.id + use.id">{{ use.name }}</span>
                          @for (option of use.options; track option) {
                            <button
                              type="button"
                              class="ui-btn"
                              [disabled]="busy()"
                              [attr.aria-describedby]="
                                'family-before-' +
                                person.id +
                                ' family-options-' +
                                person.id +
                                use.id
                              "
                              (click)="withdraw(person.id, use.id, option)"
                            >
                              @if (option === 'screen') {
                                <ng-container i18n="@@family.before.no-screen"
                                  >Tirar Tela</ng-container
                                >
                              } @else {
                                <ng-container i18n="@@family.before.no-power"
                                  >Tirar Energia</ng-container
                                >
                              }
                            </button>
                          }
                        </div>
                      }
                    }
                    @if (asking() === person.id) {
                      <div class="ui-collapse" [animate.leave]="'leaving'">
                        <div class="ui-collapse-inner">
                          <app-family-ask
                            [question]="person.question"
                            [action]="person.action"
                            [busy]="busy()"
                            (answered)="remove(person, $event)"
                          />
                        </div>
                      </div>
                    }
                  </div>
                </li>
              }
              @for (link of waiting(); track link.id) {
                <li [attr.data-row]="link.id" [animate.leave]="'ui-collapse leaving'">
                  <div class="ui-collapse-inner">
                    <div class="ui-row waiting">
                      <span class="ui-row-text" [id]="'family-before-link-' + link.id">
                        <span class="ui-row-title">{{ link.name }}</span>&ngsp;
                        <span class="ui-row-sub" i18n="@@family.before.waiting">Link esperando</span
                        >&ngsp;
                        <span class="ui-row-sub" i18n="@@family.link.until"
                          >Vale {{ link.until }}</span
                        >
                      </span>
                      <button
                        type="button"
                        class="ui-btn"
                        [disabled]="busy()"
                        [attr.aria-describedby]="'family-before-link-' + link.id"
                        (click)="cancel(link)"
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
export class FamilyBefore {
  private readonly api = inject(FamilyBeforeApi);
  private readonly now = inject(ClockService).now;
  private readonly injector = inject(Injector);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly people = signal<readonly OldPerson[]>([]);
  private readonly links = signal<readonly OldLink[]>([]);

  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  /** The row that the screen asks about. */
  protected readonly asking = signal<string | null>(null);
  protected readonly rows = computed(() =>
    this.people().map((person) => ({
      ...person,
      name: person.name || $localize`:@@family.unnamed:Pessoa sem nome`,
      ...(person.id === JOINED
        ? {
            action: $localize`:@@family.leave:Sair`,
            question: $localize`:@@family.leave-list-question:Sair desta lista? O acesso para agora.`,
          }
        : {
            action: $localize`:@@family.remove:Remover`,
            question: $localize`:@@family.remove-question:Remover esta pessoa? O acesso para agora.`,
          }),
    })),
  );

  protected readonly waiting = computed(() =>
    this.links().map((link) => ({
      ...link,
      until: untilText(link.expiresAt, this.now()).toLowerCase(),
    })),
  );

  constructor() {
    void this.load();
  }

  private async load(): Promise<void> {
    await Promise.all([
      this.api.people().then((people) => this.people.set(people)),
      this.api.links().then((links) => this.links.set(links)),
    ]);
  }

  protected cancel(link: OldLink): Promise<void> {
    return this.change(() => this.api.cancel(link), link.id);
  }

  protected withdraw(userId: string, pcId: string, option: PcOption): Promise<void> {
    return this.change(() => this.api.withdraw(userId, pcId, option));
  }

  /** The screen is read again after it: a link may have been used meanwhile. */
  private async change(work: () => Promise<void>, leaves?: string): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.error.set(null);
    try {
      await work();
      const focusNext = leaves ? focusAfterRow(this.host, leaves, this.injector) : null;
      await this.load();
      focusNext?.();
    } catch (error) {
      this.error.set(familyError(error));
    } finally {
      this.busy.set(false);
    }
  }

  protected async remove({ id, uses }: OldPerson, yes: boolean): Promise<void> {
    if (!yes) return this.asking.set(null);
    if (this.busy()) return;
    this.busy.set(true);
    this.error.set(null);
    const kept = new Set<OldUse>();
    await Promise.all(
      uses.map((use) =>
        this.api.remove(id, use).catch((error: unknown) => {
          kept.add(use);
          this.error.set(familyError(error));
        }),
      ),
    );
    const focusNext = kept.size === 0 ? focusAfterRow(this.host, id, this.injector) : null;
    // What was not removed stays on the screen, to try again.
    this.people.update((people) =>
      people
        .map((person) =>
          person.id === id ? { ...person, uses: uses.filter((use) => kept.has(use)) } : person,
        )
        .filter((person) => person.uses.length > 0),
    );
    if (kept.size === 0) {
      this.asking.set(null);
      // The open list is another one now.
      if (id === JOINED) await this.load();
    }
    this.busy.set(false);
    focusNext?.();
  }
}
