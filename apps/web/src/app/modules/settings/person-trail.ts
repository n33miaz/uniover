import { Component, effect, inject, input, untracked } from '@angular/core';
import { AuditApi } from './audit-api';
import { actorLabel, auditActionLabel, describeTarget, formatWhen } from './audit-labels';
import { AuditItem, EMPTY_QUERY, itemKey } from './audit-model';
import { SettingsGlyph } from './settings-glyph';
import { LoadingSkeleton } from '../../shared/ui/skeleton/loading-skeleton';
import { PagedList } from '../../shared/usage/paged-list';

/** O que a pessoa fez e o que fizeram na conta dela, com os nomes da trilha de Atividades, uma página por vez. */
@Component({
  selector: 'app-person-trail',
  imports: [LoadingSkeleton, SettingsGlyph],
  template: `
    @if (list.items().length > 0) {
      <ul class="ui-group">
        @for (item of list.items(); track key(item)) {
          <li class="ui-row">
            <span class="ui-row-text">
              <span class="ui-row-title">{{ title(item) }}</span>
              <span class="ui-row-sub">{{ meta(item) }}</span>
            </span>
          </li>
        }
      </ul>
    } @else if (!list.loading() && !list.failed()) {
      <p class="empty">
        <app-settings-glyph name="clock" />
        <span i18n="@@settings.trail.empty">Nenhuma atividade ainda.</span>
      </p>
    }
    @if (list.failed()) {
      <div class="failed ui-notice bad">
        <app-settings-glyph name="alert" />
        <span role="alert" i18n="@@settings.trail.failed"
          >Não foi possível carregar as atividades.</span
        >
        <button
          type="button"
          class="secondary ui-btn"
          (click)="list.more()"
          i18n="@@settings.retry"
        >
          Tentar de Novo
        </button>
      </div>
    } @else if (list.loading() && list.items().length === 0) {
      <app-loading-skeleton [kind]="'group'" [reload]="false" (retried)="list.again()" />
    } @else if (list.cursor()) {
      <button
        type="button"
        class="secondary ui-btn block"
        [disabled]="list.loading()"
        (click)="list.more()"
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

  protected readonly list = new PagedList<AuditItem>((cursor) =>
    this.api.list({ ...EMPTY_QUERY, person: this.personId() }, cursor),
  );
  protected readonly key = itemKey;

  constructor() {
    effect(() => {
      this.personId();
      untracked(() => void this.list.restart());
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
}
