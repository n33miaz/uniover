import {
  Component,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  inject,
  input,
  linkedSignal,
  output,
} from '@angular/core';
import type { TvPeopleChanges, TvPerson } from './tv-people';
import { nameOf } from './tv-people-rows';

/** Em volta do botão de salvar: se o que mudou tira alguém da TV, a pergunta entra no lugar dele antes de qualquer pedido. */
@Component({
  selector: 'app-tv-people-ask',
  template: `
    @if (asking() && question(); as text) {
      <div class="ask" role="group" tabindex="-1" [attr.aria-label]="text">
        <p>{{ text }}</p>
        <button type="button" class="ui-btn" (click)="goBack()" i18n="@@tv.share.back">
          Voltar
        </button>
        <button type="button" class="ui-btn danger" (click)="confirm()" i18n="@@tv.people.take-out">
          Tirar
        </button>
      </div>
    } @else {
      <ng-content />
    }
  `,
  styles: `
    :host {
      display: block;
    }
    .ask {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: var(--space-3) var(--space-2);
      outline: none;
    }
    p {
      grid-column: 1 / -1;
      margin: 0;
      font-weight: 650;
      overflow-wrap: anywhere;
    }
  `,
})
export class TvPeopleAsk {
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly injector = inject(Injector);

  readonly people = input.required<readonly TvPerson[] | null>();
  readonly changes = input.required<TvPeopleChanges>();
  /** Pode mandar; `true` se foi depois da pergunta. */
  readonly confirmed = output<boolean>();

  /** Um toque num interruptor desfaz a pergunta. */
  readonly asking = linkedSignal({ source: this.changes, computation: () => false });
  /** `null` se ninguém sai. */
  protected readonly question = computed(() => {
    const leaving = (this.people() ?? []).filter(({ id }) => this.changes().get(id) === false);
    if (leaving.length === 0) return null;
    return leaving.length === 1
      ? $localize`:@@tv.people.ask-one:Tirar ${nameOf(leaving[0])}:name: desta TV?`
      : $localize`:@@tv.people.ask-many:Tirar ${leaving.length}:count: pessoas desta TV?`;
  });

  start(): void {
    if (!this.question()) return this.confirmed.emit(false);
    this.asking.set(true);
    this.focus('.ask');
  }

  goBack(): void {
    this.asking.set(false);
    this.focus('.primary');
  }

  protected confirm(): void {
    this.goBack();
    this.confirmed.emit(true);
  }

  private focus(target: string): void {
    afterNextRender(() => this.host.querySelector<HTMLElement>(target)?.focus(), {
      injector: this.injector,
    });
  }
}
