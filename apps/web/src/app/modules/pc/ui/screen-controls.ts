import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';

export type FullscreenMode = 'off' | 'api' | 'css';

@Component({
  selector: 'app-pc-screen-controls',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div
      class="controls"
      role="group"
      aria-label="Teclado e tela cheia"
      i18n-aria-label="@@pc.screen.controls"
      (pointerdown)="holdKeyboard.emit()"
    >
      @if (hasFrame()) {
        <!-- O foco do campo tem de nascer neste toque (no iPhone, fora dele o teclado não abre). -->
        <button
          type="button"
          class="keyboard"
          [attr.aria-pressed]="typing()"
          [disabled]="!canSend()"
          (click)="toggleKeyboard.emit(); keepKeyboard.emit()"
        >
          <span i18n="@@pc.screen.keyboard">Teclado</span>
        </button>
      }
      @if (offerSave()) {
        <button
          type="button"
          class="save"
          [disabled]="!canSave()"
          (click)="saveImage.emit(); keepKeyboard.emit()"
        >
          <span i18n="@@pc.screen.save-image">Salvar imagem</span>
        </button>
      }
      <button
        type="button"
        class="fullscreen"
        [attr.aria-pressed]="fullscreen() !== 'off'"
        (click)="toggleFullscreen.emit(); keepKeyboard.emit()"
      >
        @if (fullscreen() === 'off') {
          <span i18n="@@pc.screen.fullscreen.enter">Tela cheia</span>
        } @else {
          <span i18n="@@pc.screen.fullscreen.exit">Sair da tela cheia</span>
        }
      </button>
    </div>
  `,
  styles: `
    .controls {
      display: flex;
      flex-wrap: wrap;
      justify-content: center;
      gap: var(--space-2);
    }
    .controls button {
      min-height: 44px;
      padding: 0 var(--space-4);
      border: 1px solid var(--a-line);
      border-radius: var(--radius);
      background: var(--a-surface);
      color: var(--a-ink);
      font: inherit;
      font-weight: 650;
      cursor: pointer;
      touch-action: manipulation;
    }
    .controls button[aria-pressed='true'] {
      background: var(--a-accent-soft);
      border-color: var(--a-accent);
    }
    button:focus-visible {
      outline: 3px solid var(--a-accent);
      outline-offset: 2px;
    }
    button:disabled {
      opacity: 0.5;
    }
  `,
})
export class PcScreenControls {
  readonly hasFrame = input(false);
  readonly canSend = input(false);
  readonly offerSave = input(false);
  readonly canSave = input(false);
  readonly typing = input(false);
  readonly fullscreen = input<FullscreenMode>('off');

  readonly holdKeyboard = output<void>();
  readonly keepKeyboard = output<void>();
  readonly toggleKeyboard = output<void>();
  readonly toggleFullscreen = output<void>();
  readonly saveImage = output<void>();
}
