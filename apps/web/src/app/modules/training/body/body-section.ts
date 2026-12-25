import { ChangeDetectionStrategy, Component, input, model } from '@angular/core';
import { TrainingGlyph } from '../shell/training-glyph';
import { BodyGlyph, type BodyGlyphName } from './body-glyph';

let nextSectionId = 0;

/**
 * Seção que se abre, no mesmo desenho das da tela de Progresso: uma linha de 60 px com ícone, título e o resumo do que há
 * dentro (o número que importa já aparece fechada), e o conteúdo logo abaixo quando aberta. O título é um `h2` com o botão
 * dentro (o padrão de acordeão acessível).
 */
@Component({
  selector: 'app-body-section',
  imports: [BodyGlyph, TrainingGlyph],
  template: `
    <h2 class="head">
      <button
        type="button"
        class="toggle ui-row"
        [attr.aria-expanded]="open()"
        [attr.aria-controls]="bodyId"
        (click)="open.set(!open())"
      >
        <span class="ui-tile"><app-body-glyph [name]="glyph()" /></span>
        <span class="ui-row-text">
          <span class="ui-row-title">{{ heading() }}</span>
          @if (summary()) {
            <span class="ui-row-sub">{{ summary() }}</span>
          }
        </span>
        <app-training-glyph class="chevron" [name]="open() ? 'up' : 'down'" />
      </button>
    </h2>
    @if (open()) {
      <div class="ui-collapse" [animate.leave]="'leaving'">
        <div class="ui-collapse-inner">
          <div class="body" [id]="bodyId">
            <ng-content />
          </div>
        </div>
      </div>
    }
  `,
  // O mesmo desenho das seções do Progresso; só o título encolhe para "Medidas e Gordura Corporal" caber numa linha.
  styleUrl: '../progress/progress-section.css',
  styles: `
    .ui-row-title {
      font-size: clamp(0.9rem, 3.8vw, 1rem);
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class BodySection {
  readonly heading = input.required<string>();
  /** O que há dentro, em uma linha ("16,9 % · Marinha · 11/10"); vazio some. */
  readonly summary = input<string>('');
  readonly glyph = input.required<BodyGlyphName>();
  readonly open = model(false);

  protected readonly bodyId = `body-section-${nextSectionId++}`;
}
