import { Component, computed, input } from '@angular/core';
import { type ConnectPhase, PHASE_STEP, STEP_COUNT } from './connect-visit';

const STEP_NAMES: readonly string[] = [
  $localize`:@@devices.connect-steps.open-page:Abrir a Página`,
  $localize`:@@devices.connect-steps.download:Baixar`,
  $localize`:@@devices.connect-steps.open-file:Abrir o Arquivo`,
  $localize`:@@devices.connect-steps.install:Instalar`,
  $localize`:@@devices.connect-steps.approve:Aprovar`,
  $localize`:@@devices.connect-steps.ready:Pronto`,
];

/** "Passo 2 de 6 · Baixar" e a barra de seis trechos. O texto é anunciado quando o passo muda sozinho. */
@Component({
  selector: 'app-connect-progress',
  template: `
    <p class="label" role="status">
      <span class="count" i18n="@@devices.connect-steps.count"
        >Passo {{ step() }} de {{ total }}</span
      >
      · {{ name() }}
    </p>
    <div class="bar" aria-hidden="true">
      @for (part of parts; track part) {
        <span class="part"><i [class.filled]="part <= step()"></i></span>
      }
    </div>
  `,
  styles: `
    :host {
      display: block;
      margin: 0 0 var(--space-5);
    }
    .label {
      margin: 0 0 var(--space-2);
      color: var(--a-ink2);
      font-size: var(--fs-small);
      font-weight: 650;
      text-align: center;
    }
    .count {
      color: var(--a-accent-ink);
    }
    .bar {
      display: grid;
      grid-template-columns: repeat(6, 1fr);
      gap: var(--space-1);
    }
    .part {
      height: 4px;
      border-radius: var(--radius-pill);
      background: var(--a-line);
      overflow: hidden;
    }
    i {
      display: block;
      height: 100%;
      border-radius: inherit;
      background: var(--a-accent);
      transform: scaleX(0);
      transform-origin: left;
      transition: transform 240ms var(--ease-out);
    }
    .filled {
      transform: none;
    }
    @media (prefers-reduced-motion: reduce) {
      i {
        transition: none;
      }
    }
  `,
})
export class ConnectProgress {
  readonly phase = input.required<ConnectPhase>();
  protected readonly total = STEP_COUNT;
  protected readonly parts = STEP_NAMES.map((_, i) => i + 1);
  protected readonly step = computed(() => PHASE_STEP[this.phase()]);
  protected readonly name = computed(() => STEP_NAMES[this.step() - 1]);
}
