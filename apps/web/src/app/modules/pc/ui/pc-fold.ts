import { NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  TemplateRef,
  contentChild,
  effect,
  inject,
  input,
  output,
  viewChild,
} from '@angular/core';
import { PressFx } from '../../../shared/ui/press-fx';
import { PcIcon } from './pc-icon';

let nextFold = 0;

/**
 * Um grupo que abre e fecha ao toque (a faixa é a `ui-collapse` do app). Quem o usa diz se está aberto, para poder manter um só
 * aberto por vez, e passa o conteúdo num `<ng-template>`: fechado, ele nem existe na tela.
 */
@Component({
  selector: 'app-pc-fold',
  imports: [NgTemplateOutlet, PcIcon, PressFx],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h3 class="title" [attr.aria-level]="level()">
      <button
        type="button"
        class="head"
        appPressFx
        [pressHoldMs]="0"
        [attr.aria-expanded]="open()"
        [attr.aria-controls]="open() ? id : null"
        (click)="toggled.emit()"
      >
        <svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path [attr.d]="icon()" /></svg>
        <span class="name">{{ heading() }}</span>
        <span class="count" aria-hidden="true">{{ count() }}</span>
        <app-pc-icon class="chevron" name="down" />
      </button>
    </h3>
    @if (open()) {
      <div #body class="ui-collapse" [id]="id" [animate.leave]="'leaving'">
        <div class="ui-collapse-inner">
          <div class="body"><ng-container [ngTemplateOutlet]="content()" /></div>
        </div>
      </div>
    }
  `,
  styleUrls: ['./press-light.css', './pc-fold.css'],
})
export class PcFold {
  readonly heading = input.required<string>();
  readonly icon = input.required<string>();
  readonly count = input.required<number>();
  readonly open = input(false);
  /** O nível do título, conforme o que vem antes dele na tela. */
  readonly level = input(3);
  readonly toggled = output<void>();

  protected readonly id = `pc-fold-${nextFold++}`;
  protected readonly content = contentChild.required(TemplateRef);
  private readonly body = viewChild<ElementRef<HTMLElement>>('body');

  constructor() {
    const host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
    // Aberto por inteiro, o grupo vem para a vista: o que estava aberto acima fechou e pode ter puxado este para fora dela. Com
    // movimento reduzido a faixa não tem animação, e a rolagem também não.
    effect(() => {
      const body = this.body()?.nativeElement;
      if (!body) return;
      const opening = body.getAnimations?.().map((animation) => animation.finished) ?? [];
      void Promise.allSettled(opening).then(() => {
        if (body.isConnected && this.open()) {
          host.scrollIntoView?.({
            block: 'nearest',
            behavior: opening.length > 0 ? 'smooth' : 'auto',
          });
        }
      });
    });
  }
}
