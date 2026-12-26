import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  computed,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { PcInput } from '../data/pc-input';
import { PcStore } from '../data/pc-store';
import type { PcMediaAction } from '../data/pc-types';
import { tick } from '../input/haptics';
import { PcFavorites } from '../ui/favorites';
import { PcNowPlayingPanel } from '../ui/now-playing';
import { PcTile } from '../ui/pc-tile';
import { remoteButtonIcon } from '../ui/remote-icons';
import { PcSlidesPanel } from '../ui/slides-panel';
import { PcTransport } from '../ui/transport';
import { PcVideoPanel } from '../ui/video-panel';
import { PcVolume } from '../ui/volume';
import { PcVolumeLevelControl } from '../ui/volume-level';

/** Os três modos da tela, na ordem em que aparecem. */
export type MediaMode = 'music' | 'video' | 'slides';
const MODES: readonly MediaMode[] = ['music', 'video', 'slides'];

/**
 * Mídia do PC, com três modos numa linha só: Música (faixa anterior e seguinte, tocar e pausar), Vídeo (saltos de 10
 * segundos, tela cheia, legendas) e Slides (anterior e próximo ocupando a tela, iniciar, ir ao slide, cronômetro). Música e
 * Vídeo dividem o volume (relativo: arrastar, ou os botões, que repetem segurando), o mudo e o parar. Embaixo, nos três, os
 * favoritos que o próprio PC deixa abrir. Os comandos de mídia saem por `sendMedia` e as teclas pela fila de entrada
 * compartilhada: os dois pelo mesmo `PcApi`, então o canal direto e a nuvem valem para tudo. Na Música e no
 * Vídeo, em cima, o "Tocando agora" do Windows do PC, para um PC que o declara; na Música, o botão do meio segue essa leitura.
 */
@Component({
  selector: 'app-pc-media-page',
  imports: [
    PcFavorites,
    PcNowPlayingPanel,
    PcSlidesPanel,
    PcTile,
    PcTransport,
    PcVideoPanel,
    PcVolume,
    PcVolumeLevelControl,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="modes" role="tablist" aria-label="Modo" i18n-aria-label="@@pc.media.modes">
      @for (item of modes; track item.id) {
        <button
          type="button"
          role="tab"
          class="mode"
          [id]="'pc-mode-' + item.id"
          [attr.data-mode]="item.id"
          [attr.aria-selected]="mode() === item.id"
          [attr.aria-controls]="mode() === item.id ? 'pc-mode-panel' : null"
          [attr.tabindex]="mode() === item.id ? 0 : -1"
          (click)="select(item.id)"
          (keydown)="onKey($event)"
        >
          {{ item.label }}
        </button>
      }
    </div>

    <div
      id="pc-mode-panel"
      class="panel"
      role="tabpanel"
      [class.grow]="mode() === 'slides'"
      [attr.aria-labelledby]="'pc-mode-' + mode()"
    >
      @if (mode() !== 'slides') {
        <app-pc-now-playing />
      }
      @switch (mode()) {
        @case ('music') {
          <app-pc-transport
            previousLabel="Faixa anterior"
            i18n-previousLabel="@@pc.media.previous"
            [playing]="playing() === true"
            [toggleLabel]="toggleLabel()"
            nextLabel="Próxima faixa"
            i18n-nextLabel="@@pc.media.next"
            (previous)="press('PREVIOUS')"
            (playPause)="press('PLAY_PAUSE')"
            (next)="press('NEXT')"
          />
        }
        @case ('video') {
          <app-pc-video-panel />
        }
        @case ('slides') {
          <app-pc-slides-panel />
        }
      }

      @if (mode() !== 'slides') {
        @if (store.supportsVolume()) {
          <app-pc-volume-level />
        }
        <app-pc-volume />
        <div class="extras">
          <button
            type="button"
            app-pc-tile
            [variant]="'row'"
            [icon]="muteIcon"
            [attr.data-action]="'mute'"
            [disabled]="!store.canSend()"
            (click)="press('MUTE')"
            i18n="@@pc.media.mute"
          >
            Mudo
          </button>
          <button
            type="button"
            app-pc-tile
            [variant]="'row'"
            [icon]="'M8 6.5h8a1.5 1.5 0 0 1 1.5 1.5v8a1.5 1.5 0 0 1-1.5 1.5H8A1.5 1.5 0 0 1 6.5 16V8A1.5 1.5 0 0 1 8 6.5z'"
            [attr.data-action]="'stop'"
            [disabled]="!store.canSend()"
            (click)="press('STOP')"
            i18n="@@pc.media.stop"
          >
            Parar
          </button>
        </div>
      }
    </div>

    <app-pc-favorites />
  `,
  styleUrls: ['../ui/press-light.css', './media.page.css'],
})
export class MediaPage {
  protected readonly store = inject(PcStore);
  private readonly input = inject(PcInput);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  protected readonly modes: readonly { readonly id: MediaMode; readonly label: string }[] = [
    { id: 'music', label: $localize`:@@pc.media.mode.music:Música` },
    { id: 'video', label: $localize`:@@pc.media.mode.video:Vídeo` },
    { id: 'slides', label: $localize`:@@pc.media.mode.slides:Slides` },
  ];
  protected readonly muteIcon = remoteButtonIcon('mute');
  protected readonly mode = signal<MediaMode>('music');

  protected select(mode: MediaMode): void {
    this.mode.set(mode);
  }

  /** As setas trocam de modo (e levam o foco junto), como numa lista de abas. */
  protected onKey(event: KeyboardEvent): void {
    const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
    if (step === 0) return;
    event.preventDefault();
    const next = MODES[(MODES.indexOf(this.mode()) + step + MODES.length) % MODES.length];
    this.mode.set(next);
    queueMicrotask(() =>
      this.host.nativeElement.querySelector<HTMLElement>(`#pc-mode-${next}`)?.focus(),
    );
  }

  private readonly nowPlaying = viewChild(PcNowPlayingPanel);
  protected readonly playing = computed(() => this.nowPlaying()?.isPlaying() ?? null);
  /** O nome do botão do meio diz o que o toque faz; sem saber se toca, diz as duas coisas. */
  protected readonly toggleLabel = computed(() => {
    const playing = this.playing();
    if (playing === null) return $localize`:@@pc.media.play-pause:Tocar ou pausar`;
    return playing ? $localize`:@@pc.media.pause:Pausar` : $localize`:@@pc.media.play:Tocar`;
  });

  protected press(action: PcMediaAction): void {
    tick();
    const sent = this.store.sendMedia(action);
    // A faixa e a pausa mudam o que toca: o "Tocando agora" pergunta de novo assim que o PC confirmou.
    if (
      action === 'PLAY_PAUSE' ||
      action === 'NEXT' ||
      action === 'PREVIOUS' ||
      action === 'STOP'
    ) {
      void sent.then((failure) => {
        if (failure === null) this.nowPlaying()?.refreshSoon();
      });
    }
  }
}
