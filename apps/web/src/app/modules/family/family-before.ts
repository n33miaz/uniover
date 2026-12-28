import { Component, computed, inject, signal } from '@angular/core';
import { familyError } from './family-api';
import { FamilyAsk } from './family-ask';
import { FamilyBeforeApi, JOINED, type OldPerson, type OldUse } from './family-before-api';

/**
 * "De antes": who uses something of the account by the old ways, and the list that the account entered by an old link. It is
 * read apart, so it never holds the rest of the screen.
 */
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
          @for (person of rows(); track person.id) {
            <li>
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
              @if (asking() === person.id) {
                <app-family-ask
                  [question]="person.question"
                  [action]="person.action"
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

  constructor() {
    void this.load();
  }

  private async load(): Promise<void> {
    this.people.set(await this.api.people());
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
  }
}
