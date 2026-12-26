import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import { PressFx } from '../../../shared/ui/press-fx';

export type FullscreenMode = 'off' | 'api' | 'css';

@Component({
  selector: 'app-pc-screen-controls',
  imports: [PressFx],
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
          class="keyboard ui-btn"
          appPressFx
          [pressHoldMs]="0"
          [attr.aria-pressed]="typing()"
          [disabled]="!canSend()"
          (click)="toggleKeyboard.emit(); keepKeyboard.emit()"
        >
          <span i18n="@@pc.screen.keyboard">Teclado</span>
        </button>
      }
      @if (hasFrame() && offerSave()) {
        <button
          type="button"
          class="save ui-btn"
          appPressFx
          [disabled]="!canSave()"
          (click)="saveImage.emit(); keepKeyboard.emit()"
        >
          <span i18n="@@pc.screen.save-image">Salvar Imagem</span>
        </button>
      }
      <button
        type="button"
        class="fullscreen ui-btn"
        appPressFx
        [pressHoldMs]="0"
        [attr.aria-pressed]="fullscreen() !== 'off'"
        (click)="toggleFullscreen.emit(); keepKeyboard.emit()"
      >
        @if (fullscreen() === 'off') {
          <span i18n="@@pc.screen.fullscreen.enter">Tela Cheia</span>
        } @else {
          <span i18n="@@pc.screen.fullscreen.exit">Sair da Tela Cheia</span>
        }
      </button>
    </div>
  `,
  styleUrl: './press-light.css',
  styles: `
    .controls {
      display: flex;
      justify-content: center;
      gap: var(--space-1);
    }
    /* One row, whatever the width: the height goes to the image. */
    .ui-btn {
      padding: 0 var(--space-2);
      font-size: var(--fs-small);
    }
    .ui-btn[aria-pressed='true'] {
      border-color: var(--a-accent);
      background: var(--a-accent-soft);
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
