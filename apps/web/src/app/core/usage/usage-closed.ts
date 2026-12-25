import { Component, computed, inject, input, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { canUseModule } from '../auth/guest-home';
import { ModuleRegistry } from '../modules/module-registry';
import { SessionState } from '../session/session-state';
import { ClosedModule, UsageTime } from './usage-time';

const DAY_MS = 24 * 60 * 60_000;

/** Quando o módulo reabre, como uma pessoa diria: hoje, amanhã ou o dia da semana. */
export function opensAtText(opensAt: string | null, now: Date): string {
  if (!opensAt) return $localize`:@@usage.closed.ask:Fale com quem administra a sua conta.`;
  const date = new Date(opensAt);
  const time = new Intl.DateTimeFormat('pt-BR', { hour: '2-digit', minute: '2-digit' }).format(
    date,
  );
  const midnight = (value: Date) =>
    new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime();
  const days = Math.round((midnight(date) - midnight(now)) / DAY_MS);
  if (days <= 0) return $localize`:@@usage.closed.today:Abre de novo hoje às ${time}:time:.`;
  if (days === 1) {
    return $localize`:@@usage.closed.tomorrow:Abre de novo amanhã às ${time}:time:.`;
  }
  const day = new Intl.DateTimeFormat('pt-BR', { weekday: 'long' }).format(date);
  return $localize`:@@usage.closed.day:Abre de novo ${day}:day: às ${time}:time:.`;
}

/**
 * O lugar do módulo quando o tempo de uso acabou: por quê, quando reabre e o que ainda está aberto. Não é um erro nem pede
 * outra entrada na conta. Se a pessoa ganhar mais tempo, "Conferir de Novo" (ou a próxima leitura) devolve o módulo.
 */
@Component({
  selector: 'app-usage-closed',
  imports: [RouterLink],
  template: `
    <section class="closed ui-rise" aria-labelledby="usage-closed-title">
      <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
        <path [attr.d]="clock" />
      </svg>
      <h1 id="usage-closed-title">{{ title() }}</h1>
      <p role="status">{{ when() }}</p>
      @if (open().length > 0) {
        <h2 class="ui-section-label" i18n="@@usage.closed.open">Ainda Aberto</h2>
        <ul class="ui-plain">
          @for (module of open(); track module.id) {
            <li>
              <a class="ui-btn secondary block" [routerLink]="module.link">{{ module.title }}</a>
            </li>
          }
        </ul>
      }
      <div class="actions">
        <a class="ui-btn primary block" routerLink="/" i18n="@@usage.closed.home"
          >Ir para o Início</a
        >
        <button
          type="button"
          class="ui-btn secondary block"
          [disabled]="checking()"
          (click)="again()"
          i18n="@@usage.closed.again"
        >
          Conferir de Novo
        </button>
      </div>
    </section>
  `,
  styles: `
    .closed {
      display: flex;
      flex-direction: column;
      gap: var(--space-3);
      max-width: 26rem;
      margin-inline: auto;
      padding: calc(var(--space-6) + var(--safe-top, 0px)) var(--gutter) var(--space-6);
      text-align: center;
    }
    svg {
      align-self: center;
      width: 56px;
      height: 56px;
      fill: none;
      stroke: var(--a-accent-ink);
      stroke-linecap: round;
      stroke-linejoin: round;
      stroke-width: 1.5;
    }
    h1 {
      margin: 0;
      font-size: 1.375rem;
      text-wrap: balance;
    }
    p {
      margin: 0;
      color: var(--a-ink2);
    }
    ul,
    .actions {
      display: flex;
      flex-direction: column;
      gap: var(--space-2);
    }
  `,
})
export class UsageClosed {
  private readonly usage = inject(UsageTime);
  private readonly session = inject(SessionState);
  private readonly registry = inject(ModuleRegistry);

  readonly closed = input.required<ClosedModule>();

  protected readonly clock = 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z M12 7v5l3.2 2';
  protected readonly checking = signal(false);
  protected readonly when = computed(() => opensAtText(this.closed().opensAt, new Date()));
  protected readonly title = computed(() => {
    const { module, reason } = this.closed();
    if (reason === 'hours') {
      return module === 'tv'
        ? $localize`:@@usage.closed.tv-hours:A TV está fora do horário`
        : $localize`:@@usage.closed.pc-hours:O PC está fora do horário`;
    }
    return module === 'tv'
      ? $localize`:@@usage.closed.tv-minutes:O tempo da TV acabou por hoje`
      : $localize`:@@usage.closed.pc-minutes:O tempo do PC acabou por hoje`;
  });

  /** O que a conta pode abrir agora, na ordem do catálogo. */
  protected readonly open = computed(() => {
    const role = this.session.role();
    const permissions = this.session.knownPermissions();
    return this.registry.modules.flatMap((module) => {
      const link = this.registry.path(module);
      const usable =
        link !== null &&
        canUseModule(role, permissions, module.id) &&
        !this.usage.isClosed(module.id);
      return usable ? [{ id: module.id, title: module.title, link }] : [];
    });
  });

  protected async again(): Promise<void> {
    this.checking.set(true);
    await this.usage.check();
    this.checking.set(false);
  }
}
