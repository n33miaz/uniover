import { DOCUMENT } from '@angular/common';
import { Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { problemOf } from '../../core/auth/api-problem';
import { SessionState } from '../../core/session/session-state';
import { LoadingSkeleton } from '../../shared/ui/skeleton/loading-skeleton';
import { MyFamilyUsage } from './my-usage-section.families';
import { MyUsage, PeopleApi } from './people-api';
import { SettingsGlyph } from './settings-glyph';
import { durationText, limitsText } from './usage-limits';
import { UsageView, timedModuleName } from './usage-view';

/** O que cada código de `measured` quer dizer; o que a tela não conhece vira uma indicação genérica, nunca o código. */
function measuredText(code: string): string {
  switch (code) {
    case 'last-access':
      return $localize`:@@settings.my-usage.measured.last-access:último acesso`;
    case 'active-sessions':
      return $localize`:@@settings.my-usage.measured.sessions:aparelhos com a conta aberta`;
    case 'home':
      return $localize`:@@settings.my-usage.measured.home:como você deixou o Início`;
    case 'tv.commands':
      return $localize`:@@settings.my-usage.measured.tv-commands:quantos comandos foram para a TV`;
    case 'training.workouts':
      return $localize`:@@settings.my-usage.measured.workouts:quantos treinos você fez`;
    case 'time.module:tv':
      return $localize`:@@settings.my-usage.measured.tv-time:tempo na TV`;
    case 'time.module:pc':
      return $localize`:@@settings.my-usage.measured.pc-time:tempo no PC`;
    case 'last-activity':
      return $localize`:@@settings.my-usage.measured.last-activity:última atividade`;
    case 'devices':
      return $localize`:@@settings.my-usage.measured.devices:TVs e PCs que você usou`;
    case 'limits':
      return $localize`:@@settings.my-usage.measured.limits:limites de tempo`;
    default:
      return $localize`:@@settings.my-usage.measured.other:outros números de uso`;
  }
}

/**
 * O que a própria pessoa vê sobre o seu uso (`GET /me/usage`): os limites, quanto resta hoje, quanto usou, o que é medido e
 * quem administra a conta. São os mesmos números que quem administra vê.
 */
@Component({
  selector: 'app-my-usage-section',
  imports: [LoadingSkeleton, MyFamilyUsage, SettingsGlyph, UsageView],
  template: `
    <section class="section" aria-labelledby="usage-title">
      <h2 id="usage-title" class="ui-section-label" i18n="@@settings.my-usage.title">
        Seu Tempo de Uso
      </h2>
      <details class="card ui-card" [open]="startsOpen" (toggle)="toggle($any($event.target).open)">
        <summary i18n="@@settings.my-usage.open">Limites, Uso e Quem Administra</summary>
        @if (usage(); as usage) {
          <div class="body">
            <ul class="limits ui-plain">
              @for (row of rows(); track row.module) {
                <li>
                  <strong>{{ row.name }}</strong>
                  <span>{{ row.limit }}</span>
                  @if (row.left) {
                    <span class="left">{{ row.left }}</span>
                  }
                </li>
              }
            </ul>
            <app-usage-view [time]="usage" />
            <p class="hint">{{ managers() }}</p>
            <p class="hint">{{ measured() }}</p>
            @if (usage.families?.length) {
              <app-my-family-usage [families]="usage.families" />
            }
          </div>
        } @else if (failed(); as text) {
          <div class="failed ui-notice bad">
            <app-settings-glyph name="alert" />
            <span role="alert">{{ text }}</span>
            <button type="button" class="secondary ui-btn" (click)="load()" i18n="@@settings.retry">
              Tentar de Novo
            </button>
          </div>
        } @else {
          <app-loading-skeleton [count]="1" [reload]="false" (retried)="load()" />
        }
      </details>
    </section>
  `,
  styleUrls: ['./settings-shared.css', './fold.css'],
  styles: `
    .card {
      padding: var(--space-2) var(--space-4);
    }
    .body {
      display: flex;
      flex-direction: column;
      gap: var(--space-4);
      padding-block: var(--space-2);
    }
    .limits {
      display: flex;
      flex-direction: column;
      gap: var(--space-3);
    }
    li {
      display: flex;
      flex-direction: column;
      overflow-wrap: anywhere;
    }
    .left {
      color: var(--a-ink2);
      font-size: var(--fs-small);
    }
  `,
})
export class MyUsageSection {
  private readonly api = inject(PeopleApi);
  private readonly session = inject(SessionState);

  protected readonly usage = signal<MyUsage | null>(null);
  protected readonly failed = signal<string | null>(null);

  /** Quem chega pela busca das Configurações já a encontra aberta. Não muda depois: quem abre e fecha é o toque. */
  protected readonly startsOpen = inject(DOCUMENT).location.hash === '#usage-title';
  /** Só lê para quem abre. */
  protected readonly opened = signal(this.startsOpen);

  protected readonly rows = computed(() =>
    (this.usage()?.modules ?? []).map(({ module, limits, minutesLeftToday }) => ({
      module,
      name: timedModuleName(module),
      limit: limitsText(limits),
      left:
        minutesLeftToday == null
          ? null
          : $localize`:@@settings.my-usage.left:Restam ${durationText(Number(minutesLeftToday))}:time: hoje`,
    })),
  );

  protected readonly managers = computed(() => {
    const names = (this.usage()?.managedBy ?? []).map(({ displayName }) => displayName);
    if (names.length === 0) {
      return $localize`:@@settings.my-usage.no-manager:Ninguém mais administra a sua conta.`;
    }
    const list = new Intl.ListFormat('pt-BR').format(names);
    return $localize`:@@settings.my-usage.managers:Quem administra a sua conta e vê isto: ${list}:names:.`;
  });

  protected readonly measured = computed(() => {
    const texts = new Set((this.usage()?.measured ?? []).map(measuredText));
    const list = new Intl.ListFormat('pt-BR').format(texts);
    return $localize`:@@settings.my-usage.measured:O que é medido: ${list}:list:. Nunca o que você digita ou assiste.`;
  });

  constructor() {
    effect(() => {
      const wanted = this.opened() && this.session.isAuthenticated();
      if (wanted && !untracked(this.usage)) untracked(() => void this.load());
    });
  }

  protected toggle(open: boolean): void {
    this.opened.set(open);
  }

  protected async load(): Promise<void> {
    this.failed.set(null);
    try {
      this.usage.set(await this.api.myUsage());
    } catch (error) {
      this.failed.set(
        problemOf(error)?.isNetwork
          ? $localize`:@@settings.my-usage.offline:Sem conexão. O seu tempo aparece quando ela voltar.`
          : $localize`:@@settings.my-usage.failed:Não foi possível ler o seu tempo de uso.`,
      );
    }
  }
}
