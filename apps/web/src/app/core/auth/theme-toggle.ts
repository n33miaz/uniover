import { Component, computed, inject } from '@angular/core';
import { SlideSwitch } from '../../shared/ui/slide-switch';
import { AppearanceService } from '../session/appearance.service';
import { ThemeService } from '../theme/theme.service';
import { AuthGlyph } from './auth-glyph';

/**
 * Troca de tema das telas de entrada: um toque alterna entre claro e escuro, e o arrasto leva a pílula a um lado, pela
 * mesma preferência de Ajustes (`AppearanceService`, guardada no aparelho). O rótulo diz o que o toque faz; a pílula
 * fica sob o tema atual.
 */
@Component({
  selector: 'app-theme-toggle',
  imports: [AuthGlyph, SlideSwitch],
  template: `
    <button type="button" class="ui-tap" [attr.aria-label]="label()" (click)="flip()">
      <span [appSlideSwitch]="dark() ? 1 : 0" [slideCount]="2" (slidePicked)="choose($event === 1)">
        <app-auth-glyph name="sun" [class.current]="!dark()" />
        <app-auth-glyph name="moon" [class.current]="dark()" />
      </span>
    </button>
  `,
  styleUrl: '../../shared/ui/slide-switch.css',
  styles: `
    button {
      --glyph-size: 20px;
      display: block;
      width: calc(2 * var(--tap));
      height: var(--tap);
      padding: 0;
      border: 0;
      border-radius: var(--radius-pill);
      background: none;
      color: var(--a-ink2);
      box-shadow: var(--shadow-1);
      cursor: pointer;
    }
    .slide-switch {
      box-sizing: border-box;
      height: 100%;
    }
    app-auth-glyph {
      position: relative;
      place-self: center;
    }
    app-auth-glyph.current {
      color: var(--a-accent-ink, var(--a-ink));
    }
    @media (hover: hover) {
      button:hover .slide-switch {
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
    this.choose(!this.dark());
  }

  protected choose(dark: boolean): void {
    this.appearance.set(dark ? 'dark' : 'light');
  }
}
