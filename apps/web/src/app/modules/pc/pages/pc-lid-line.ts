import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  computed,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import { PcAvailability } from '../../../core/modules/pc-availability';
import { PcStore } from '../data/pc-store';
import type { PcLidAction, PcLidSide, PcLidState } from '../data/pc-types';
import { tick } from '../input/haptics';

interface LidOption {
  readonly value: PcLidAction;
  readonly label: string;
}

/**
 * O que o PC faz ao fechar a tampa, na tomada e na bateria. Mostra o que o Windows diz valer agora, e cada escolha vale na hora.
 * Um toque durante um pedido espera a vez dele: só o último de cada lado sai. Se a troca falha, a marca volta ao que vale.
 */
@Component({
  selector: 'app-pc-lid-line',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h2 id="pc-lid-title" i18n="@@pc.lid.title">Ao Fechar a Tampa</h2>
    @for (side of sides; track side.id) {
      <div class="side">
        <p [id]="'pc-lid-' + side.id">
          {{ side.label }}
          @if (state()?.[side.id] === 'shutdown') {
            <span class="now" i18n="@@pc.lid.shutdown">(agora: desligar)</span>
          }
        </p>
        <div
          class="options"
          role="radiogroup"
          [attr.aria-labelledby]="'pc-lid-title pc-lid-' + side.id"
        >
          @for (option of options(); track option.value) {
            <label>
              <input
                type="radio"
                [name]="'pc-lid-' + side.id"
                [value]="option.value"
                [checked]="shown(side.id) === option.value"
                [disabled]="state() === null || !store.canSend()"
                (change)="choose(side.id, option.value)"
              />
              <span>{{ option.label }}</span>
            </label>
          }
        </div>
      </div>
    }
    @if (message(); as text) {
      <p class="error ui-notice bad" role="alert">{{ text }}</p>
      @if (state() === null) {
        <button
          type="button"
          class="ui-btn"
          [disabled]="!store.canSend()"
          (click)="read()"
          i18n="@@pc.lid.retry"
        >
          Tentar de Novo
        </button>
      }
    }
    <p class="hint" i18n="@@pc.lid.hint">
      Com a tampa fechada, o controle só funciona se o PC continuar ligado.
    </p>
  `,
  styles: `
    :host {
      display: grid;
      gap: var(--space-3);
      min-width: 0;
    }
    h2,
    p {
      margin: 0;
    }
    h2 {
      font-size: var(--fs-body);
      font-weight: 650;
    }
    /* A coluna não cresce com o conteúdo: a caixa das escolhas nunca passa do cartão. */
    .side {
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      gap: var(--space-1);
    }
    .side p,
    .hint {
      color: var(--a-ink2);
      font-size: var(--fs-small);
    }
    /* O que não cabe na linha desce e ocupa a largura toda. */
    .options {
      display: flex;
      flex-wrap: wrap;
      gap: var(--space-1);
      padding: 4px;
      border: 1px solid var(--a-line);
      border-radius: var(--radius);
      background: var(--a-surface-2);
    }
    label {
      position: relative;
      display: grid;
      flex: 1 1 auto;
      place-items: center;
      min-height: var(--tap);
      padding: 0 var(--space-1);
      border: 1px solid transparent;
      border-radius: calc(var(--radius) - 4px);
      font-size: var(--fs-small);
      font-weight: 650;
      text-align: center;
    }
    /* Com as três, a linha só quebra quando nem a palavra mais longa de cada uma cabe; a sobra é de "Continuar Ligado". */
    .options:has(label:nth-child(3)) label {
      flex-basis: min-content;
    }
    .options:has(label:nth-child(3)) label:first-child {
      flex-grow: 99999;
    }
    input {
      position: absolute;
      inset: 0;
      width: 100%;
      height: 100%;
      margin: 0;
      opacity: 0;
      cursor: pointer;
    }
    input:disabled {
      cursor: default;
    }
    label:has(input:disabled) {
      color: var(--a-ink3);
    }
    label:has(input:checked) {
      border-color: var(--a-accent);
      background: var(--a-accent-soft);
      color: var(--a-accent-ink);
    }
    label:has(input:focus-visible) {
      outline: 3px solid var(--a-accent);
      outline-offset: 2px;
    }
  `,
})
export class PcLidLine {
  protected readonly store = inject(PcStore);
  private readonly availability = inject(PcAvailability);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  /** O que o Windows disse valer; `null` antes da primeira leitura. */
  protected readonly state = signal<PcLidState | null>(null);
  protected readonly message = signal<string | null>(null);
  /** As escolhas tocadas que ainda não têm resposta. */
  private readonly picked = signal<Partial<Record<PcLidSide, PcLidAction>>>({});
  private waiting: Partial<Record<PcLidSide, PcLidAction>> = {};
  private sending = false;

  protected readonly sides: readonly { readonly id: PcLidSide; readonly label: string }[] = [
    { id: 'ac', label: $localize`:@@pc.lid.plugged:Na tomada` },
    { id: 'dc', label: $localize`:@@pc.lid.battery:Na bateria` },
  ];
  private readonly all: readonly LidOption[] = [
    { value: 'nothing', label: $localize`:@@pc.lid.nothing:Continuar Ligado` },
    { value: 'sleep', label: $localize`:@@pc.lid.sleep:Suspender` },
    { value: 'hibernate', label: $localize`:@@pc.lid.hibernate:Hibernar` },
  ];
  /** Hibernar só num PC com a hibernação ligada, como o botão, ou se é o que já vale. */
  protected readonly options = computed(() => {
    const state = this.state();
    const hibernates =
      this.store.supportsHibernate() || state?.ac === 'hibernate' || state?.dc === 'hibernate';
    return this.all.filter((option) => option.value !== 'hibernate' || hibernates);
  });

  constructor() {
    // O que se leu de um PC não vale para o próximo; e um PC que voltou pode ter mudado.
    effect(() => {
      this.availability.inUse();
      const ready = this.store.canSend();
      untracked(() => {
        this.state.set(null);
        this.message.set(null);
        this.picked.set({});
        this.waiting = {};
        if (ready) void this.read();
      });
    });
  }

  protected shown(side: PcLidSide): PcLidState[PcLidSide] | undefined {
    return this.picked()[side] ?? this.state()?.[side];
  }

  protected async read(): Promise<void> {
    this.message.set(null);
    const result = await this.store.lid();
    if (result.ok) this.state.set(result.value);
    else if (result.failure.kind !== 'cancelled') this.message.set(result.failure.message);
  }

  protected async choose(side: PcLidSide, value: PcLidAction): Promise<void> {
    tick();
    this.picked.update((picked) => ({ ...picked, [side]: value }));
    this.waiting = { ...this.waiting, [side]: value };
    if (this.sending) return;
    this.sending = true;
    this.message.set(null);
    while (Object.keys(this.waiting).length > 0) {
      const change = this.waiting;
      this.waiting = {};
      const result = await this.store.lid(change);
      if (result.ok) {
        this.state.set(result.value);
      } else if (result.failure.kind !== 'cancelled') {
        this.waiting = {};
        this.message.set(result.failure.message);
        // Sem resposta, ou com só parte aceita, o Windows pode ter mudado: a marca segue o que ele diz agora.
        if (result.failure.kind === 'failed' || result.failure.kind === 'timeout') {
          const now = await this.store.lid();
          if (now.ok) this.state.set(now.value);
        }
      }
    }
    this.picked.set({});
    this.sending = false;
    this.markWhatIsValid();
  }

  /** O navegador marcou a opção no toque: uma recusa que chega antes do próximo desenho não muda a ligação, e a marca ficaria. */
  private markWhatIsValid(): void {
    for (const input of this.host.querySelectorAll('input')) {
      input.checked = this.sides.some(
        ({ id }) => input.name === `pc-lid-${id}` && input.value === this.shown(id),
      );
    }
  }
}
