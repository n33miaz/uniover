import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import type { Route } from '@angular/router';
import { ownerOnlyGuard } from '../../core/auth/role.guard';
import { SessionState } from '../../core/session/session-state';

/** Se a rota só abre para o administrador. O próprio guarda responde: não há uma segunda lista para esquecer. */
export function isOwnerOnly(route: Route | null | undefined): boolean {
  return route?.canMatch?.includes(ownerOnlyGuard) ?? false;
}

/**
 * A marca "Admin" do que só o administrador vê: uma palavra na tela (nunca só cor) e a frase inteira para o leitor de tela.
 * Vai dentro do título, da linha ou da seção que ela marca. Para qualquer outra conta, ou com o papel ainda desconhecido,
 * não desenha nada.
 */
@Component({
  selector: 'app-admin-mark',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (admin()) {
      <span class="tag" aria-hidden="true" i18n="@@admin-mark.tag">Admin</span>
      <span class="ui-visually-hidden" i18n="@@admin-mark.label">só o administrador vê</span>
    }
  `,
  styles: `
    :host {
      position: relative;
      display: inline-block;
      flex: none;
      /* Cabe na altura de um rótulo de seção: a linha que ganha a marca não cresce. */
      margin-block: -2px;
      vertical-align: middle;
    }
    .tag {
      display: block;
      padding: 0 6px;
      border: 1px solid currentColor;
      border-radius: var(--radius-pill);
      color: var(--a-accent-ink);
      font-size: 0.6875rem;
      font-weight: 700;
      letter-spacing: normal;
      line-height: 16px;
      text-transform: none;
      white-space: nowrap;
    }
  `,
})
export class AdminMark {
  private readonly session = inject(SessionState);
  protected readonly admin = computed(() => this.session.role() === 'owner');
}
