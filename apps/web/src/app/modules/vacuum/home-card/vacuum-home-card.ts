import { DOCUMENT } from '@angular/common';
import { ChangeDetectionStrategy, Component, DestroyRef, computed, inject } from '@angular/core';
import { Skeleton } from '../../../shared/ui/skeleton/skeleton';
import { TvIcon } from '../../../shared/ui/tv-icon';
import { blankOf } from '../vacuum-errors';
import { VacuumStore } from '../vacuum-store';
import {
  batteryOf,
  controlOf,
  errorOf,
  stateText,
  type VacuumCommand,
  type VacuumUnit,
} from '../vacuum-types';

/** The robot is in its base, or on the way: to send it there would do nothing. */
const AT_BASE: readonly unknown[] = ['charging', 'charged', 'returning'];

/** What the card says in the place of the keys; `again` reads the robot once more. */
interface Blank {
  readonly title: string;
  readonly text: string;
  readonly again: boolean;
}

/**
 * "Aspirador" in its card of the home: the first robot, as in the page, with its state, its battery and its main keys. It reads
 * when it comes and when the app is back in front, and sends one command at a time.
 */
@Component({
  selector: 'app-vacuum-home-card',
  imports: [Skeleton, TvIcon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './vacuum-home-card.css',
  template: `
    @if (blank(); as blank) {
      <p class="title">{{ blank.title }}</p>
      <p class="text">{{ blank.text }}</p>
      @if (blank.again) {
        <button type="button" class="ui-btn" (click)="again()" i18n="@@vacuum.retry">
          Tentar de Novo
        </button>
      }
    } @else if (ready(); as unit) {
      <p class="name">{{ unit.name }}</p>
      @if (notice(); as notice) {
        <p class="alert" role="alert">{{ notice }}</p>
      } @else {
        <p class="says" role="status">{{ says() }}</p>
      }
      @if (cleaning() || dock()) {
        <div class="keys">
          @if (cleaning(); as cleaning) {
            <button
              type="button"
              class="ui-btn"
              [attr.aria-disabled]="sending() || null"
              (click)="send(unit, { control: cleaning.id, value: cleaning.value !== true })"
            >
              @if (cleaning.value === true) {
                <app-tv-icon name="media-pause" />
                <span i18n="@@vacuum.pause">Pausar</span>
              } @else {
                <app-tv-icon name="media-play" />
                <span i18n="@@vacuum.clean">Limpar</span>
              }
            </button>
          }
          @if (dock(); as dock) {
            <button
              type="button"
              class="ui-btn"
              [attr.aria-disabled]="sending() || null"
              (click)="send(unit, { control: dock.id })"
            >
              <app-tv-icon name="home" />
              <span i18n="@@vacuum.dock">Voltar à Base</span>
            </button>
          }
        </div>
      }
    } @else {
      <span appSkeleton class="wait"></span>
      <span appSkeleton class="wait key"></span>
    }
  `,
})
export class VacuumHomeCard {
  private readonly store = inject(VacuumStore);

  private readonly unit = computed<VacuumUnit | undefined>(() => this.store.units()?.[0]);
  protected readonly ready = computed(() => (this.unit()?.controls ? this.unit() : undefined));
  private readonly note = computed(() => {
    const note = this.store.note();
    return note?.unit === this.unit()?.id ? note : null;
  });
  protected readonly sending = computed(() => this.note()?.kind === 'sending');
  protected readonly cleaning = computed(() => controlOf(this.unit(), 'cleaning'));
  protected readonly dock = computed(() =>
    AT_BASE.includes(controlOf(this.unit(), 'state')?.value)
      ? undefined
      : controlOf(this.unit(), 'dock'),
  );
  protected readonly says = computed(() => {
    const unit = this.unit();
    if (!unit) return '';
    if (this.sending()) return $localize`:@@vacuum.note.sending:Enviando`;
    const battery = batteryOf(unit);
    return battery === null
      ? stateText(unit)
      : $localize`:@@home-card.vacuum.says:${stateText(unit)}:state: · Bateria ${battery}:battery:%`;
  });
  protected readonly notice = computed(() => {
    const note = this.note();
    if (note?.kind === 'failed') return note.text;
    const error = this.sending() ? null : errorOf(this.unit());
    return error && $localize`:@@vacuum.error:Erro do robô: ${error}:error:`;
  });
  protected readonly blank = computed<Blank | null>(() => {
    const unit = this.unit();
    const failure = unit ? unit.failure : this.store.failure();
    if (failure) {
      const { title, text, way } = blankOf(failure);
      return { title, text, again: way === 'read' };
    }
    if (unit || this.store.units() === null) return null;
    return {
      title: $localize`:@@vacuum.none.title:Nenhum Robô Conectado`,
      text: $localize`:@@home-card.vacuum.none:Abra o Aspirador para procurar o seu.`,
      again: false,
    };
  });

  constructor() {
    const doc = inject(DOCUMENT);
    const seen = () => {
      if (doc.visibilityState === 'visible') void this.store.refresh();
    };
    doc.addEventListener('visibilitychange', seen);
    inject(DestroyRef).onDestroy(() => doc.removeEventListener('visibilitychange', seen));
    void this.store.open();
  }

  protected send({ id }: VacuumUnit, command: VacuumCommand): void {
    if (!this.sending()) this.store.command(id, command);
  }

  protected again(): void {
    void this.store.again(this.unit()?.id);
  }
}
