import { Component, computed, inject, signal } from '@angular/core';
import { familyError } from './family-api';
import { FamilyAsk } from './family-ask';
import { FamilyBeforeApi, type OldPerson, type OldUse } from './family-before-api';

/** "De antes": who uses something of the account by the old ways. It is read apart, so it never holds the rest of the screen. */
@Component({
  selector: 'app-family-before',
  imports: [FamilyAsk],
  template: `
    @if (rows().length > 0) {
      <section>
        <h2 class="ui-section-label" i18n="@@family.before">De antes</h2>
        @if (error(); as error) {
          <p class="ui-notice bad" role="alert">{{ error }}</p>
        }
        <ul class="ui-group">
          @for (person of rows(); track person.userId) {
            <li>
              <div class="ui-row">
                <span class="ui-row-text" [id]="'family-before-' + person.userId">
                  <span class="ui-row-title">{{ person.name }}</span>&ngsp;
                  @for (use of person.uses; track use.id) {
                    <span class="ui-row-sub">{{ use.name }}</span>&ngsp;
                  }
                </span>
                @if (asking() !== person.userId) {
                  <button
                    type="button"
                    class="ui-btn"
                    [disabled]="busy()"
                    [attr.aria-describedby]="'family-before-' + person.userId"
                    (click)="asking.set(person.userId)"
                    i18n="@@family.remove"
                  >
                    Remover
                  </button>
                }
              </div>
              @if (asking() === person.userId) {
                <app-family-ask
                  question="Remover esta pessoa? O acesso para agora."
                  i18n-question="@@family.remove-question"
                  action="Remover"
                  i18n-action="@@family.remove"
                  [busy]="busy()"
                  (answered)="remove(person, $event)"
                />
              }
            </li>
          }
        </ul>
      </section>
    }
  `,
  styleUrl: './family.css',
})
export class FamilyBefore {
  private readonly api = inject(FamilyBeforeApi);
  private readonly people = signal<readonly OldPerson[]>([]);

  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  /** The person that the screen asks about removing. */
  protected readonly asking = signal<string | null>(null);
  protected readonly rows = computed(() =>
    this.people().map((person) => ({
      ...person,
      name: person.name || $localize`:@@family.unnamed:Pessoa sem nome`,
    })),
  );

  constructor() {
    void this.api.people().then((people) => this.people.set(people));
  }

  protected async remove({ userId, uses }: OldPerson, yes: boolean): Promise<void> {
    if (!yes) return this.asking.set(null);
    if (this.busy()) return;
    this.busy.set(true);
    this.error.set(null);
    const kept = new Set<OldUse>();
    await Promise.all(
      uses.map((use) =>
        this.api.remove(userId, use).catch((error: unknown) => {
          kept.add(use);
          this.error.set(familyError(error));
        }),
      ),
    );
    // What was not removed stays on the screen, to try again.
    this.people.update((people) =>
      people
        .map((person) =>
          person.userId === userId
            ? { ...person, uses: uses.filter((use) => kept.has(use)) }
            : person,
        )
        .filter((person) => person.uses.length > 0),
    );
    if (kept.size === 0) this.asking.set(null);
    this.busy.set(false);
  }
}
