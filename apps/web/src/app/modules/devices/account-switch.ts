import { Injectable, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import { AuthService } from '../../core/auth/auth.service';

/** A folha que estava aberta quando a pessoa trocou de conta: a do código ou a de conectar este PC. */
export type SwitchSheet = 'pair' | 'connect';

export interface SwitchPlan {
  /** A tela para onde voltar; só ela retoma o que ficou guardado. */
  readonly path: string;
  /** O endereço da volta, quando leva mais que a tela (o programa que espera em `/conectar`). */
  readonly returnTo?: string;
  readonly sheet?: SwitchSheet;
  readonly code?: string;
}

/** Depois disso o código já venceu: a volta não o traz. */
const KEEP_MS = 10 * 60_000;

/**
 * "Não é você? Troque de conta": sai da conta aberta, passa pela entrada e volta ao mesmo passo. O código fica só na memória
 * desta aba, uma vez e por pouco tempo: nunca vai ao endereço nem ao armazenamento.
 */
@Injectable({ providedIn: 'root' })
export class AccountSwitch {
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  private kept: (SwitchPlan & { readonly until: number }) | null = null;

  /** Saindo da conta: nada mais se aprova com ela. */
  readonly leaving = signal(false);

  async leave(plan: SwitchPlan): Promise<void> {
    if (this.leaving()) return;
    this.leaving.set(true);
    this.kept = { ...plan, until: Date.now() + KEEP_MS };
    try {
      await this.auth.logout();
      // A saída leva à entrada sem destino; este diz para onde voltar.
      await this.router.navigateByUrl(this.auth.loginUrlTree(plan.returnTo ?? plan.path), {
        replaceUrl: true,
      });
    } finally {
      this.leaving.set(false);
    }
  }

  /** O que esta tela tinha aberto antes da troca; vale uma vez. */
  resume(path: string): { readonly sheet: SwitchSheet; readonly code: string } | null {
    const kept = this.kept;
    if (kept?.path !== path) return null;
    this.kept = null;
    return kept.sheet && Date.now() < kept.until
      ? { sheet: kept.sheet, code: kept.code ?? '' }
      : null;
  }
}
