import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { ClockService } from '../../../../core/time/clock.service';
import { AppIcon } from '../../ui/app-icon';
import { TvIcon } from '../../../../shared/ui/tv-icon';
import { LivreAppRow, PREVIEW_MAX_TILES, gradientCss, previewClock } from '../data/livre-config';
import { LivreConfig } from '../data/livre-types';

/**
 * A Home da TV em miniatura, fiel ao launcher: fundo (degradê ou foto com o escurecimento), relógio grande e centralizado com
 * a data e, embaixo, a fileira centrada de apps em círculos. Todas as medidas são frações da altura da tela, as mesmas do
 * launcher (`Metrics`): o desenho na TV e esta miniatura têm a mesma proporção em qualquer tamanho. A altura é a de uma tela
 * 16:9 e vem da largura do quadro (`cqw`), então a miniatura acompanha a coluna sem medir nada em código. Os círculos de Rede
 * e de Entradas e o nome do sistema no canto seguem as chaves, quando a tela as oferece. É um desenho: o leitor de tela ouve
 * só o rótulo.
 */
@Component({
  selector: 'app-livre-preview',
  imports: [AppIcon, TvIcon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div
      class="frame"
      role="img"
      aria-label="Pré-visualização da Home da TV"
      i18n-aria-label="@@tv-livre.preview.label"
    >
      <div class="stage" [style.background]="gradient()" [class]="sizes()">
        @if (photo(); as url) {
          <img class="photo" [src]="url" alt="" draggable="false" />
          <span class="dim" [style.opacity]="config().wallpaper.dim"></span>
        }
        <div class="content">
          <!-- Na TV a data tem a própria chave: sem o relógio ela continua na tela. -->
          @if (config().clock.enabled || config().clock.date) {
            <div class="clock">
              @if (config().clock.enabled) {
                <p class="time">{{ clock().time }}</p>
              }
              @if (config().clock.date) {
                <p class="date">{{ clock().date }}</p>
              }
            </div>
          }
          <ul class="row">
            @for (app of shown(); track app.package) {
              <li class="tile">
                <app-tv-app-icon class="icon" [shortcut]="app.subject" />
                @if (config().icons.labels === 'always') {
                  <span class="name">{{ app.label }}</span>
                }
              </li>
            }
            @if (config().builtin.sleep) {
              <li class="tile sleep">
                <span class="icon gear"><app-tv-icon name="sleep" /></span>
              </li>
            }
            @if (network()) {
              <li class="tile network">
                <span class="icon gear"><app-tv-icon name="wifi" /></span>
              </li>
            }
            @if (inputs()) {
              <li class="tile inputs">
                <span class="icon gear"><app-tv-icon name="input" /></span>
              </li>
            }
            @if (config().builtin.settings) {
              <li class="tile settings">
                <span class="icon gear"><app-tv-icon name="settings" /></span>
              </li>
            }
          </ul>
        </div>
        @if (brand()) {
          <span class="brand">{{ systemName }}</span>
        }
      </div>
    </div>
  `,
  styles: `
    :host {
      display: block;
    }
    .frame {
      container-type: inline-size;
      aspect-ratio: 16 / 9;
      overflow: hidden;
      border: 1px solid var(--a-line);
      border-radius: var(--radius);
      background: #000;
      box-shadow: var(--shadow-1);
    }
    /* 1 unidade = a altura da tela (a largura do quadro dividida por 16:9). */
    .stage {
      --u: 56.25cqw;
      --clock: 0.17;
      --date: 0.04;
      --icon: 0.18;
      position: relative;
      width: 100%;
      height: 100%;
      color: #fff;
    }
    .stage.clock-medium {
      --clock: 0.11;
      --date: 0.032;
    }
    .stage.clock-small {
      --clock: 0.07;
      --date: 0.026;
    }
    .stage.icon-small {
      --icon: 0.14;
    }
    .stage.icon-large {
      --icon: 0.22;
    }
    .photo {
      position: absolute;
      inset: 0;
      width: 100%;
      height: 100%;
      object-fit: cover;
      user-select: none;
      -webkit-user-select: none;
    }
    .dim {
      position: absolute;
      inset: 0;
      background: #000;
    }
    .content {
      position: absolute;
      inset: 0;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: calc(var(--u) * 0.09);
      padding: 0 calc(var(--u) * 0.12);
    }
    .clock {
      text-align: center;
    }
    .time,
    .date {
      margin: 0;
    }
    .time {
      font-size: calc(var(--u) * var(--clock));
      font-weight: 300;
      line-height: 1;
      font-variant-numeric: tabular-nums;
    }
    .date {
      margin-top: calc(var(--u) * 0.015);
      color: rgb(255 255 255 / 0.8);
      font-size: calc(var(--u) * var(--date));
      line-height: 1.2;
    }
    .row {
      display: flex;
      justify-content: center;
      gap: calc(var(--u) * 0.045);
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .tile {
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: calc(var(--u) * 0.022);
      min-width: 0;
    }
    .icon {
      --tile: calc(var(--u) * var(--icon));
      --tile-radius: 50%;
      --tile-edge: rgb(255 255 255 / 0.18);
    }
    .name {
      max-width: calc(var(--u) * 0.24);
      overflow: hidden;
      font-size: max(7px, calc(var(--u) * 0.026));
      font-weight: 500;
      line-height: 1.15;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    /* O nome do sistema no canto, com as medidas de BrandMark no launcher. */
    .brand {
      position: absolute;
      right: calc(var(--u) * 0.03);
      bottom: calc(var(--u) * 0.03);
      font-size: calc(var(--u) * 0.022);
      font-weight: 500;
      letter-spacing: 0.08em;
      opacity: 0.4;
    }
    /* Os círculos do sistema (Dormir, Rede, Entradas, Configurações da TV), no fim da fileira como no launcher. */
    .gear {
      display: grid;
      place-items: center;
      width: var(--tile);
      height: var(--tile);
      border-radius: 50%;
      background: #4a5a8c;
      color: #fff;
    }
    /* O traço ocupa 52% do círculo, como no launcher (folga de 24% por lado). */
    .gear app-tv-icon {
      width: 52%;
      height: 52%;
    }
  `,
})
export class LivrePreview {
  readonly config = input.required<LivreConfig>();
  /** O que a Home mostrará, na ordem do launcher (a tela calcula, a miniatura só desenha). */
  readonly apps = input.required<readonly LivreAppRow[]>();
  /** A foto de fundo como `data:`, quando há; o fundo em foto sem ela cai no degradê, como no launcher. */
  readonly photoUrl = input<string | null>(null);
  /** Se a tela oferece as chaves de Rede, Entradas e nome do sistema (launcher que as conhece). */
  readonly extras = input(false);

  protected readonly systemName = 'UniOver';
  private readonly now = inject(ClockService).now;

  protected readonly gradient = computed(() =>
    gradientCss(this.config().wallpaper.colors, this.config().wallpaper.angle),
  );
  protected readonly photo = computed(() =>
    this.config().wallpaper.type === 'photo' ? this.photoUrl() : null,
  );
  protected readonly clock = computed(() => previewClock(this.now(), this.config().clock));
  protected readonly sizes = computed(
    () => `clock-${this.config().clock.size} icon-${this.config().icons.size}`,
  );
  protected readonly network = computed(() => this.extras() && this.config().builtin.network);
  protected readonly inputs = computed(() => this.extras() && this.config().builtin.inputs);
  protected readonly brand = computed(() => this.extras() && this.config().builtin.brand);
  /** Cabem poucos círculos na miniatura; cada círculo do sistema ligado ocupa um lugar. */
  protected readonly shown = computed(() => {
    const builtin = this.config().builtin;
    const reserved = [builtin.sleep, this.network(), this.inputs(), builtin.settings].filter(
      Boolean,
    ).length;
    return this.apps().slice(0, Math.max(0, PREVIEW_MAX_TILES - reserved));
  });
}
