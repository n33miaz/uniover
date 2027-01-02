import { DOCUMENT } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  effect,
  inject,
  input,
  linkedSignal,
  untracked,
  viewChildren,
} from '@angular/core';
import { ClimateAvailability } from '../../../core/modules/climate-availability';
import { TvIcon } from '../../../shared/ui/tv-icon';
import { ClimateHoldKey } from '../climate-hold-key';
import { degrees, stateLabel } from '../climate-labels';
import { ClimateStore } from '../climate-store';
import { isOn, limitsOf, nudgedTarget, type ClimateUnit } from '../climate-types';

/** What the card says in the place of the keys. */
interface Blank {
  readonly title: string;
  readonly text: string;
  readonly again?: boolean;
}

/**
 * "Ar" in its card of the home: the first unit, as in the page, with its room, its degrees and its power. It reads when its
 * card comes to the front and when the app is back with it there, and every command goes through the store of the module, one
 * at a time. It stays drawn when another card comes, and then it reads nothing.
 */
@Component({
  selector: 'app-climate-home-card',
  imports: [ClimateHoldKey, TvIcon],
  providers: [ClimateStore],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './climate-home-card.css',
  template: `
    @if (blank(); as blank) {
      <div class="calm">
        <p class="title">{{ blank.title }}</p>
        <p class="text">{{ blank.text }}</p>
        @if (blank.again) {
          <button
            type="button"
            class="ui-btn secondary"
            (click)="store.refresh()"
            i18n="@@climate.retry"
          >
            Tentar de Novo
          </button>
        }
      </div>
    } @else if (unit(); as unit) {
      <div class="box">
        <div class="words">
          <p class="name" [class.long]="unit.name.length > 18" [title]="unit.name">
            {{ unit.name }}
          </p>
          @if (failure(); as failure) {
            <p class="alert" role="alert">{{ failure }}</p>
          } @else {
            <p class="says" role="status">{{ says() }}</p>
          }
        </div>
        <div class="keys">
          @if (limits()) {
            <div class="pill">
              <button
                type="button"
                class="step"
                aria-label="Menos um grau"
                i18n-aria-label="@@climate.less"
                [attr.aria-disabled]="switching() || null"
                (appHoldKey)="nudge(-1)"
              >
                <app-tv-icon name="minus" />
              </button>
              <span class="degrees">{{ target() }}</span>
              <button
                type="button"
                class="step"
                aria-label="Mais um grau"
                i18n-aria-label="@@climate.more"
                [attr.aria-disabled]="switching() || null"
                (appHoldKey)="nudge(1)"
              >
                <app-tv-icon name="plus" />
              </button>
            </div>
          }
          <button
            type="button"
            class="key power"
            [class.on]="unit.state.power"
            [attr.aria-label]="powerLabel()"
            [attr.aria-disabled]="switching() || null"
            (click)="power(unit)"
          >
            <app-tv-icon name="power" />
            <span>{{ unit.state.power ? turnOff : turnOn }}</span>
          </button>
        </div>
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
export class ClimateHomeCard {
  /** This is the card in front. The home tells it. */
  readonly current = input(false);

  protected readonly store = inject(ClimateStore);
  private readonly keys = viewChildren(ClimateHoldKey);
  protected readonly turnOn = $localize`:@@home-card.climate.on:Ligar`;
  protected readonly turnOff = $localize`:@@home-card.climate.off:Desligar`;

  protected readonly unit = computed<ClimateUnit | undefined>(() => this.store.units()[0]);
  /** The power was asked and has no answer yet: until then nothing else is sent. */
  protected readonly switching = linkedSignal({
    source: () => this.store.account(),
    computation: () => false,
  });
  /** The limits of the degrees, when there are degrees to change now; the same rule as the page. */
  protected readonly limits = computed(() => {
    const unit = this.unit();
    return unit && isOn(unit) && unit.state.mode !== 'fan' ? limitsOf(unit) : null;
  });
  protected readonly target = computed(() => {
    const target = this.unit()?.state.target ?? null;
    return target === null ? '--' : `${degrees(target)}°`;
  });
  protected readonly powerLabel = computed(() => {
    const unit = this.unit();
    return unit?.state.power
      ? $localize`:@@climate.power.off:Desligar ${unit.name}:name:`
      : $localize`:@@climate.power.on:Ligar ${unit?.name}:name:`;
  });
  protected readonly says = computed(() => {
    const unit = this.unit();
    if (!unit) return '';
    if (this.store.note()?.kind === 'sending') return $localize`:@@climate.note.sending:Enviando`;
    const { current } = unit.state;
    const room =
      current === null
        ? ''
        : $localize`:@@climate.room.degrees:Ambiente ${degrees(current)}:degrees:°`;
    return [stateLabel(unit), room].filter(Boolean).join(' · ');
  });
  protected readonly failure = computed(() => {
    const note = this.store.note();
    return note?.kind === 'failed' ? note.text : null;
  });

  protected readonly blank = computed<Blank | null>(() => {
    const unit = this.unit();
    const note = this.store.note();
    // The last reading failed: what is here may be old, even with a unit online, and the person can ask again.
    if (note?.kind === 'failed' && note.unit === null)
      return {
        title: $localize`:@@climate.unread.title:Ar Indisponível`,
        text: note.text,
        again: true,
      };
    if (unit?.online) return null;
    if (unit)
      return {
        title: $localize`:@@climate.offline.title:Ar sem Conexão`,
        text: unit.name,
        again: true,
      };
    switch (this.store.connection()) {
      case null:
        return null;
      case 'none':
      case 'refused':
        return {
          title: $localize`:@@home-card.climate.unconnected:Ar Ainda Não Conectado`,
          text: $localize`:@@home-card.climate.unconnected-text:Abra o Ar para conectar a conta da marca.`,
        };
      case 'busy':
        return {
          title: $localize`:@@climate.busy.title:Pedidos Demais`,
          text: $localize`:@@home-card.climate.busy:Espere alguns minutos e tente de novo.`,
        };
      default:
        return {
          title: $localize`:@@climate.none.title:Nenhum Ar Encontrado`,
          text: $localize`:@@climate.none:Só aparece o ar que tem Wi-Fi e já está no aplicativo da marca.`,
        };
    }
  });

  constructor() {
    const doc = inject(DOCUMENT);
    const availability = inject(ClimateAvailability);
    const seen = () => {
      if (doc.visibilityState !== 'visible') this.store.flush();
      else if (this.current()) void this.store.refresh();
    };
    doc.addEventListener('visibilitychange', seen);
    inject(DestroyRef).onDestroy(() => {
      doc.removeEventListener('visibilitychange', seen);
      this.store.flush();
    });
    // The module was turned off meanwhile: its card leaves the home.
    effect(() => {
      if (this.store.gone()) availability.tell(false);
    });
    effect(() => {
      const current = this.current();
      // Another account came in place: its units are others.
      this.store.account();
      untracked(() => {
        if (current) void this.store.refresh();
        else {
          // A key still held stops here. The degrees that waited for the finger to rest leave with the card.
          for (const key of this.keys()) key.stop();
          this.store.flush();
        }
      });
    });
  }

  /** Reads the unit again: a second quick touch may come before the card is drawn. */
  protected nudge(direction: 1 | -1): void {
    if (!this.current()) return;
    const [unit, limits] = [this.unit(), this.limits()];
    if (!unit || !limits || this.switching()) return;
    const next = nudgedTarget(unit, limits, direction);
    if (next !== unit.state.target) this.store.setTarget(unit.id, next);
  }

  protected async power(unit: ClimateUnit): Promise<void> {
    if (this.switching()) return;
    const account = this.store.account();
    this.switching.set(true);
    await this.store.change(unit.id, { power: !unit.state.power });
    if (account === this.store.account()) this.switching.set(false);
  }
}
