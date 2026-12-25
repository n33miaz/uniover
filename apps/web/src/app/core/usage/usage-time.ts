import { DOCUMENT } from '@angular/common';
import { HttpClient, HttpContext, HttpErrorResponse } from '@angular/common/http';
import {
  DestroyRef,
  Injectable,
  InjectionToken,
  Injector,
  computed,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import { firstValueFrom } from 'rxjs';
import type { components } from '../api/generated/schema';
import { APP_CONFIG } from '../config/app-config';
import { QUIET_REQUEST } from '../connectivity/quiet-request';
import { SessionState } from '../session/session-state';

/** Os módulos que têm limite de tempo. */
export type TimedModule = 'tv' | 'pc';

/** O módulo que o tempo de uso fechou: por quê, e quando reabre (`null`: a API não sabe dizer). */
export interface ClosedModule {
  readonly module: TimedModule;
  readonly reason: 'minutes' | 'hours';
  readonly opensAt: string | null;
}

/** O módulo aberto que fecha daqui a pouco. */
export interface UsageWarning {
  readonly module: TimedModule;
  readonly closesAt: string;
}

export interface UsageTimeOptions {
  /** De quanto em quanto tempo o app confere o tempo de quem tem limite, com o módulo aberto. */
  readonly pollMs: number;
  /** Quanto a primeira leitura espera ao entrar no módulo, para os pedidos dele irem antes. */
  readonly settleMs: number;
}

export const USAGE_TIME_OPTIONS = new InjectionToken<UsageTimeOptions>('USAGE_TIME_OPTIONS', {
  providedIn: 'root',
  factory: () => ({ pollMs: 60_000, settleMs: 1_500 }),
});

type ModuleUsage = components['schemas']['ModuleUsage'];
type ClosedByModule = Partial<Record<TimedModule, ClosedModule>>;

const PROBLEM = /\/usage-time$/;

function moduleOf(permission: unknown): TimedModule | null {
  return permission === 'module:tv' ? 'tv' : permission === 'module:pc' ? 'pc' : null;
}

/** A recusa `usage-time` da API, ou `null` para qualquer outro erro. */
function closedBy(error: unknown): ClosedModule | null {
  if (!(error instanceof HttpErrorResponse) || error.status !== 403) return null;
  const body = error.error as Record<string, unknown> | null;
  const module = moduleOf(body?.['module']);
  if (!module || !PROBLEM.test(String(body?.['type']))) return null;
  const opensAt = body?.['opensAt'];
  return {
    module,
    reason: body?.['code'] === 'usage_outside_hours' ? 'hours' : 'minutes',
    opensAt: typeof opensAt === 'string' ? opensAt : null,
  };
}

/** A linha do aviso: a hora em que fecha, que não precisa mudar a cada minuto. */
export function usageWarningText({ module, closesAt }: UsageWarning): string {
  const at = new Intl.DateTimeFormat('pt-BR', { hour: '2-digit', minute: '2-digit' }).format(
    new Date(closesAt),
  );
  return module === 'tv'
    ? $localize`:@@usage.warning.tv:O tempo da TV acaba às ${at}:time:.`
    : $localize`:@@usage.warning.pc:O tempo do PC acaba às ${at}:time:.`;
}

/**
 * O tempo de uso da TV e do PC para quem os usa (ADR 0051). Quem decide é a API, que recusa com `usage-time`; aqui fica só o
 * que a tela mostra: o módulo fechado e a hora em que reabre (`closed`) e o aviso de que o tempo está no fim (`warning`).
 *
 * A casca diz em qual módulo a pessoa está (`enter`). O dono não tem limite e nunca gera esta leitura; o convidado gera uma ao
 * entrar no módulo e, só se tiver limite, outra a cada `pollMs` com a página à vista. Uma leitura que falha não diz nada.
 */
@Injectable({ providedIn: 'root' })
export class UsageTime {
  private readonly injector = inject(Injector);
  private readonly session = inject(SessionState);
  private readonly options = inject(USAGE_TIME_OPTIONS);
  private readonly doc = inject(DOCUMENT);

  private readonly entered = signal<TimedModule | null>(null);
  private readonly closedModules = signal<ClosedByModule>({});
  private readonly ending = signal<UsageWarning | null>(null);
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** Cada leitura ganha um número: a resposta de antes de trocar de módulo ou de conta é descartada. */
  private sequence = 0;

  private readonly guest = computed(() =>
    this.session.isAuthenticated() && this.session.isGuest() ? this.session.accountId() : null,
  );

  /** O módulo em que a pessoa está, se o tempo dele acabou. */
  readonly closed = computed<ClosedModule | null>(() => {
    const module = this.entered();
    return module && this.session.isGuest() ? (this.closedModules()[module] ?? null) : null;
  });

  /** O tempo do módulo em que a pessoa está fecha em poucos minutos. */
  readonly warning = computed<UsageWarning | null>(() => {
    const ending = this.ending();
    return ending && ending.module === this.entered() && !this.closed() ? ending : null;
  });

  constructor() {
    let account: string | null = null;
    effect(() => {
      const guest = this.guest();
      const module = this.entered();
      untracked(() => {
        if (guest && guest !== account) {
          if (account) this.closedModules.set({});
          account = guest;
        }
        this.ending.set(null);
        this.stop();
        // Sem pressa: num módulo já fechado a própria API recusa o primeiro pedido, e a tela entra na hora.
        if (guest && module) {
          this.timer = setTimeout(() => void this.check(), this.options.settleMs);
        }
      });
    });
    const onVisible = () => {
      if (this.timer !== undefined && this.doc.visibilityState === 'visible') void this.check();
    };
    this.doc.addEventListener('visibilitychange', onVisible);
    inject(DestroyRef).onDestroy(() => {
      this.stop();
      this.doc.removeEventListener('visibilitychange', onVisible);
    });
  }

  /** A pessoa entrou num módulo com limite de tempo, ou saiu dele (`null`). */
  enter(module: TimedModule | null): void {
    this.entered.set(module);
  }

  /** Se o tempo deste módulo acabou, até onde o app sabe. */
  isClosed(module: string): boolean {
    return module in this.closedModules();
  }

  /** Um pedido falhou: se foi pelo tempo de uso, o módulo dele está fechado. */
  note(error: unknown): void {
    const closed = closedBy(error);
    if (!closed) return;
    this.closedModules.update((all) => ({ ...all, [closed.module]: closed }));
    if (closed.module === this.entered()) this.schedule(true);
  }

  /** Pergunta de novo à API. Quem ganhou mais tempo volta a usar o módulo sem recarregar a página. */
  async check(): Promise<void> {
    this.stop();
    const sequence = this.sequence;
    let modules: readonly ModuleUsage[];
    try {
      // Só na hora do pedido: o `HttpClient` depende do interceptador, que depende deste serviço.
      const answer = await firstValueFrom(
        this.injector
          .get(HttpClient)
          .get<components['schemas']['MyUsageResponse']>(
            `${APP_CONFIG.apiBase}/v1/identity/me/usage`,
            { context: new HttpContext().set(QUIET_REQUEST, true) },
          ),
      );
      modules = answer.modules ?? [];
    } catch {
      if (sequence === this.sequence) this.schedule(true);
      return;
    }
    if (sequence !== this.sequence) return;

    const closed: ClosedByModule = {};
    let ending: UsageWarning | null = null;
    let limited = false;
    for (const usage of modules) {
      const module = moduleOf(usage.module);
      if (!module) continue;
      if (!usage.open) {
        const reason = usage.reason === 'hours' ? 'hours' : 'minutes';
        closed[module] = { module, reason, opensAt: usage.opensAt };
      }
      if (module !== this.entered()) continue;
      limited = !usage.open || usage.limits.length > 0;
      if (usage.warning && usage.closesAt) ending = { module, closesAt: usage.closesAt };
    }
    this.closedModules.set(closed);
    this.ending.set(ending);
    this.schedule(limited);
  }

  private stop(): void {
    this.sequence++;
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  /** A próxima leitura: no intervalo ou, se vier antes, na hora em que o módulo reabre. */
  private schedule(again: boolean): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (!again || !this.guest() || !this.entered()) return;
    const opensAt = this.closed()?.opensAt;
    const untilOpen = opensAt ? new Date(opensAt).getTime() - Date.now() + 500 : Infinity;
    const wait = untilOpen > 500 ? Math.min(untilOpen, this.options.pollMs) : this.options.pollMs;
    this.timer = setTimeout(() => {
      if (this.doc.visibilityState === 'hidden') this.schedule(true);
      else void this.check();
    }, wait);
  }
}
