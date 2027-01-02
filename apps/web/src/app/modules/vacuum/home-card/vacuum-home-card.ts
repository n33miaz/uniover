import { DOCUMENT } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  effect,
  inject,
  input,
  untracked,
} from '@angular/core';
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
 * when its card comes to the front and when the app is back with it there, and sends one command at a time. It stays drawn when
 * another card comes, and then it reads nothing.
 */
@Component({
  selector: 'app-vacuum-home-card',
  imports: [TvIcon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './vacuum-home-card.css',
  template: `
    @if (blank(); as blank) {
      <div class="calm">
        <p class="title">{{ blank.title }}</p>
        <p class="text">{{ blank.text }}</p>
        @if (blank.again) {
          <button type="button" class="ui-btn secondary" (click)="again()" i18n="@@vacuum.retry">
            Tentar de Novo
          </button>
        }
      </div>
    } @else if (ready(); as unit) {
      <div class="box">
        <div class="words">
          <p class="name" [class.long]="unit.name.length > 18" [title]="unit.name">
            {{ unit.name }}
          </p>
          @if (notice(); as notice) {
            <p class="alert" role="alert">{{ notice }}</p>
          } @else {
            <p class="says" role="status">{{ says() }}</p>
          }
        </div>
        @if (cleaning() || dock()) {
          <div class="keys">
            @if (cleaning(); as cleaning) {
              <button
                type="button"
                class="key"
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
                class="key"
                [attr.aria-disabled]="sending() || null"
                (click)="send(unit, { control: dock.id })"
              >
                <app-tv-icon name="home" />
                <span i18n="@@vacuum.dock">Voltar à Base</span>
              </button>
            }
          </div>
        }
      </div>
    } @else {
      <div class="box" aria-hidden="true">
        <span class="ui-skeleton"></span>
        <div class="keys">
          <span class="ui-skeleton"></span>
          <span class="ui-skeleton"></span>
        </div>
      </div>
    }
  `,
})
export class VacuumHomeCard {
  /** This is the card in front. The home tells it. */
  readonly current = input(false);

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
    // A list that failed says it even when a robot from before is still here.
    const failure = this.store.failure() ?? unit?.failure;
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

  private destroyed = false;
  private readonly inFront = () => !this.destroyed && this.current();

  constructor() {
    const doc = inject(DOCUMENT);
    const seen = () => {
      if (this.current() && doc.visibilityState === 'visible')
        void this.store.refresh(this.inFront);
    };
    doc.addEventListener('visibilitychange', seen);
    inject(DestroyRef).onDestroy(() => {
      this.destroyed = true;
      doc.removeEventListener('visibilitychange', seen);
    });
    let opened = false;
    effect(() => {
      if (!this.current()) return;
      // Back in front, the card keeps what it showed until the robot answers.
      untracked(
        () => void (opened ? this.store.refresh(this.inFront) : this.store.open(this.inFront)),
      );
      opened = true;
    });
  }

  protected send({ id }: VacuumUnit, command: VacuumCommand): void {
    if (!this.sending()) this.store.command(id, command);
  }

  protected again(): void {
    void this.store.again(this.unit()?.id, this.inFront);
  }
}
