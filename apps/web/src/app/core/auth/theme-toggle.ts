import { Component, computed, inject } from '@angular/core';
import { AppearanceService } from '../session/appearance.service';
import { ThemeService } from '../theme/theme.service';
import { AuthGlyph } from './auth-glyph';

/**
 * Troca de tema das telas de entrada: um toque alterna entre claro e escuro pela mesma preferência de Ajustes
 * (`AppearanceService`, guardada no aparelho). O rótulo diz o que o toque faz; o desenho mostra o tema de destino.
 */
@Component({
  selector: 'app-theme-toggle',
  imports: [AuthGlyph],
  template: `
    <button type="button" class="ui-tap" [attr.aria-label]="label()" (click)="flip()">
      <app-auth-glyph [name]="dark() ? 'sun' : 'moon'" />
    </button>
  `,
  styles: `
    button {
      --glyph-size: 22px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: var(--tap);
      height: var(--tap);
      padding: 0;
      border: 1px solid var(--a-line);
      border-radius: 50%;
      background: var(--a-surface);
      color: var(--a-ink2);
      box-shadow: var(--shadow-1);
      cursor: pointer;
    }
    @media (hover: hover) {
      button:hover {
        border-color: var(--a-accent);
      }
    }
  `,
})
export class ThemeToggle {
  private readonly appearance = inject(AppearanceService);
  private readonly system = inject(ThemeService);

  protected readonly dark = computed(() => {
    const preference = this.appearance.preference();
    return preference === 'auto' ? this.system.theme() === 'dark' : preference === 'dark';
  });

  protected readonly label = computed(() =>
    this.dark()
      ? $localize`:@@auth.theme.to-light:Usar tema claro`
      : $localize`:@@auth.theme.to-dark:Usar tema escuro`,
  );

  protected flip(): void {
    this.appearance.set(this.dark() ? 'light' : 'dark');
  }
}
