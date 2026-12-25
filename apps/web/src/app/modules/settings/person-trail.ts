import { Component, effect, inject, input, signal, untracked } from '@angular/core';
import { AuditApi } from './audit-api';
import { actorLabel, auditActionLabel, describeTarget, formatWhen } from './audit-labels';
import { AuditItem, EMPTY_QUERY, itemKey } from './audit-model';
import { SettingsGlyph } from './settings-glyph';
import { LoadingSkeleton } from '../../shared/ui/skeleton/loading-skeleton';

/** O que a pessoa fez e o que fizeram na conta dela, com os nomes da trilha de Atividades, uma página por vez. */
@Component({
  selector: 'app-person-trail',
  imports: [LoadingSkeleton, SettingsGlyph],
  template: `
    @if (items().length > 0) {
      <ul class="ui-group">
        @for (item of items(); track key(item)) {
          <li class="ui-row">
            <span class="ui-row-text">
              <span class="ui-row-title">{{ title(item) }}</span>
              <span class="ui-row-sub">{{ meta(item) }}</span>
            </span>
          </li>
        }
      </ul>
    } @else if (!loading() && !failed()) {
      <p class="empty">
        <app-settings-glyph name="clock" />
        <span i18n="@@settings.trail.empty">Nenhuma atividade ainda.</span>
      </p>
    }
    @if (failed()) {
      <div class="failed ui-notice bad">
        <app-settings-glyph name="alert" />
        <span role="alert" i18n="@@settings.trail.failed"
          >Não foi possível carregar as atividades.</span
        >
        <button type="button" class="secondary ui-btn" (click)="more()" i18n="@@settings.retry">
          Tentar de Novo
        </button>
      </div>
    } @else if (loading() && items().length === 0) {
      <app-loading-skeleton [kind]="'group'" [reload]="false" (retried)="more()" />
    } @else if (cursor()) {
      <button
        type="button"
        class="secondary ui-btn block"
        [disabled]="loading()"
        (click)="more()"
        i18n="@@settings.trail.more"
      >
        Carregar Mais
      </button>
    }
  `,
  styleUrl: './settings-shared.css',
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      gap: var(--space-3);
    }
  `,
})
export class PersonTrail {
  private readonly api = inject(AuditApi);

  readonly personId = input.required<string>();

  protected readonly items = signal<readonly AuditItem[]>([]);
  protected readonly cursor = signal<string | null>(null);
  protected readonly loading = signal(false);
  protected readonly failed = signal(false);
  protected readonly key = itemKey;

  constructor() {
    effect(() => {
      this.personId();
      untracked(() => {
        this.items.set([]);
        this.cursor.set(null);
        void this.more();
      });
    });
  }

  protected title(item: AuditItem): string {
    const own = item.targetAccount?.id === this.personId();
    const target = own ? null : describeTarget(item);
    const action = auditActionLabel(item.action);
    return target ? `${action}: ${target}` : action;
  }

  /** Quem agiu só aparece quando não foi a própria pessoa. */
  protected meta(item: AuditItem): string {
    const when = formatWhen(item.occurredAt);
    return item.actor?.id === this.personId() ? when : `${actorLabel(item)} · ${when}`;
  }

  protected async more(): Promise<void> {
    const person = this.personId();
    this.loading.set(true);
    this.failed.set(false);
    try {
      const page = await this.api.list({ ...EMPTY_QUERY, person }, this.cursor());
      if (person !== this.personId()) return;
      this.items.update((items) => [...items, ...page.items]);
      this.cursor.set(page.nextCursor);
    } catch {
      this.failed.set(true);
    } finally {
      this.loading.set(false);
    }
  }
}
