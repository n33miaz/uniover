import { Component, DestroyRef, inject, input, signal } from '@angular/core';
import { CONNECT_VISIT_CONFIG } from './connect-visit';

/** Quanto dura a saída na tela (o mesmo tempo da transição). */
const LEAVE_MS = 200;

/**
 * Aviso que se confirma e some sozinho depois de `noticeMs`. Some só da vista: o texto continua para o leitor de tela
 * enquanto a fase dele durar. Quem o usa o põe dentro de uma região `role="status"` que já está na página: criada junto
 * com o texto, muitos leitores não a anunciam.
 */
@Component({
  selector: 'app-transient-notice',
  template: `<p
    class="ui-notice ok"
    [class.leaving]="leaving()"
    [class.ui-visually-hidden]="gone()"
  >
    {{ text() }}
  </p>`,
  styles: `
    p {
      justify-content: center;
      background: color-mix(in srgb, var(--tone) 10%, var(--a-surface-raised));
      box-shadow: var(--shadow-2);
      text-align: center;
      transition:
        opacity var(--dur-base) var(--ease-out),
        transform var(--dur-base) var(--ease-out);
    }
    @starting-style {
      p {
        opacity: 0;
        transform: translateY(12px);
      }
    }
    .leaving {
      opacity: 0;
      transform: translateY(12px);
    }
    @media (prefers-reduced-motion: reduce) {
      p {
        transition: none;
      }
    }
  `,
})
export class TransientNotice {
  readonly text = input.required<string>();
  protected readonly leaving = signal(false);
  protected readonly gone = signal(false);

  constructor() {
    const { noticeMs } = inject(CONNECT_VISIT_CONFIG);
    const leave = setTimeout(() => this.leaving.set(true), noticeMs);
    const hide = setTimeout(() => this.gone.set(true), noticeMs + LEAVE_MS);
    inject(DestroyRef).onDestroy(() => {
      clearTimeout(leave);
      clearTimeout(hide);
    });
  }
}
