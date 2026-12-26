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
import { PcPrefs } from '../data/pc-prefs';
import { shortcutById } from '../data/pc-shortcuts';
import { PcStore } from '../data/pc-store';
import type { PcMediaAction } from '../data/pc-types';
import { tick } from '../input/haptics';
import { PcFavorites } from '../ui/favorites';
import { PcNowPlayingPanel } from '../ui/now-playing';
import { PcFold } from '../ui/pc-fold';
import { PC_ICON_PATHS } from '../ui/pc-icon';
import { PcTile } from '../ui/pc-tile';
import { remoteButtonIcon } from '../ui/remote-icons';
import { PcShortcutCells } from '../ui/shortcut-cells';
import { PcSlidesPanel } from '../ui/slides-panel';
import { PcTransport, type TransportKey } from '../ui/transport';
import { PcVolume } from '../ui/volume';

/** Os dois modos da tela, na ordem em que aparecem. */
export type MediaMode = 'play' | 'slides';
const MODES: readonly MediaMode[] = ['play', 'slides'];

/**
 * Mídia do PC, com dois modos numa linha só. Tocar é um cartão com o "Tocando agora" do Windows (para um PC que o declara) e
 * faixa, 10 segundos e tocar numa fileira; embaixo, a barra do volume e, num grupo que abre ao toque, o resto do vídeo. Slides
 * tem anterior e próximo ocupando a tela, iniciar, ir ao slide e o cronômetro. No fim, nos dois, os favoritos que o próprio PC
 * deixa abrir.
 *
 * Faixa, tocar, parar e volume saem por `sendMedia` e valem para o programa que toca. As outras são teclas do catálogo de
 * atalhos, que o player só escuta com o foco: até o primeiro toque numa delas há um aviso de uma linha, que não volta.
 */
@Component({
  selector: 'app-pc-media-page',
  imports: [
    PcFavorites,
    PcFold,
    PcNowPlayingPanel,
    PcShortcutCells,
    PcSlidesPanel,
    PcTile,
    PcTransport,
    PcVolume,
  ],
  host: { '[class.switched]': 'switched()' },
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div
      class="modes"
      [class.right]="mode() === 'slides'"
      role="tablist"
      aria-label="Modo"
      i18n-aria-label="@@pc.media.modes"
    >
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
          (click)="show(item.id)"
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
      @if (mode() === 'slides') {
        <app-pc-slides-panel />
      } @else {
        <div class="card">
          <app-pc-now-playing />
          <app-pc-transport [keys]="keys()" [playing]="playing() === true" />
          @if (!prefs.videoHintSeen()) {
            <p class="hint" i18n="@@pc.video.hint">O player precisa estar em foco.</p>
          }
        </div>
        <app-pc-volume />
        <app-pc-fold
          heading="Mais Controles do Vídeo"
          i18n-heading="@@pc.media.more"
          [icon]="moreIcon"
          [level]="2"
          [count]="extras.length + 1"
          [open]="more()"
          (toggled)="more.set(!more())"
        >
          <ng-template>
            <app-pc-shortcut-cells [ids]="extras" (used)="seen()">
              <button
                type="button"
                app-pc-tile
                [icon]="stopIcon"
                [disabled]="!store.canSend()"
                (click)="press('STOP')"
                i18n="@@pc.media.stop"
              >
                Parar
              </button>
            </app-pc-shortcut-cells>
          </ng-template>
        </app-pc-fold>
      }
    </div>

    <app-pc-favorites />
  `,
  styleUrls: ['../ui/press-light.css', './media.page.css'],
})
export class MediaPage {
  protected readonly store = inject(PcStore);
  protected readonly prefs = inject(PcPrefs);
  private readonly input = inject(PcInput);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  protected readonly modes: readonly { readonly id: MediaMode; readonly label: string }[] = [
    { id: 'play', label: $localize`:@@pc.media.mode.play:Tocar` },
    { id: 'slides', label: $localize`:@@pc.media.mode.slides:Slides` },
  ];
  protected readonly moreIcon = PC_ICON_PATHS.options;
  protected readonly stopIcon = remoteButtonIcon('stop');
  protected readonly extras: readonly string[] = [
    'video-back-5',
    'video-forward-5',
    'video-fullscreen',
    'video-subtitles',
    'video-volume-down',
    'video-volume-up',
    'video-mute',
    'play-pause',
  ];
  protected readonly mode = signal<MediaMode>('play');
  protected readonly more = signal(false);
  /** A pessoa já trocou de modo: só então o conteúdo entra com movimento (na abertura é a página, ou a folha, que se move). */
  protected readonly switched = signal(false);

  protected show(mode: MediaMode): void {
    if (mode === this.mode()) return;
    this.switched.set(true);
    this.mode.set(mode);
  }

  /** As setas trocam de modo (e levam o foco junto), como numa lista de abas. */
  protected onKey(event: KeyboardEvent): void {
    const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
    if (step === 0) return;
    event.preventDefault();
    const next = MODES[(MODES.indexOf(this.mode()) + step + MODES.length) % MODES.length];
    this.show(next);
    queueMicrotask(() =>
      this.host.nativeElement.querySelector<HTMLElement>(`#pc-mode-${next}`)?.focus(),
    );
  }

  private readonly nowPlaying = viewChild(PcNowPlayingPanel);
  protected readonly playing = computed(() => this.nowPlaying()?.isPlaying() ?? null);
  /** O nome do botão do meio diz o que o toque faz; sem saber se toca, diz as duas coisas. */
  private readonly toggleLabel = computed(() => {
    const playing = this.playing();
    if (playing === null) return $localize`:@@pc.media.play-pause:Tocar ou pausar`;
    return playing ? $localize`:@@pc.media.pause:Pausar` : $localize`:@@pc.media.play:Tocar`;
  });
  protected readonly keys = computed<readonly TransportKey[]>(() => [
    {
      action: 'previous',
      label: $localize`:@@pc.media.previous:Faixa anterior`,
      press: () => this.press('PREVIOUS'),
    },
    {
      action: 'back',
      label: $localize`:@@pc.video.back-10:Voltar 10 segundos`,
      disabled: this.input.held(),
      press: () => this.jump('video-back-10'),
    },
    { action: 'toggle', label: this.toggleLabel(), press: () => this.press('PLAY_PAUSE') },
    {
      action: 'forward',
      label: $localize`:@@pc.video.forward-10:Avançar 10 segundos`,
      disabled: this.input.held(),
      press: () => this.jump('video-forward-10'),
    },
    {
      action: 'next',
      label: $localize`:@@pc.media.next:Próxima faixa`,
      press: () => this.press('NEXT'),
    },
  ]);

  /** A tecla do catálogo e nada mais: as teclas armadas na tela do mouse não valem aqui. */
  private jump(id: 'video-back-10' | 'video-forward-10'): void {
    const action = shortcutById(id)?.action;
    if (action?.kind === 'keys' && this.input.plain(action.key, action.modifiers)) this.seen();
  }

  protected seen(): void {
    if (!this.prefs.videoHintSeen()) this.prefs.set({ videoHintSeen: true });
  }

  /** Muda o que toca: o "Tocando agora" pergunta de novo assim que o PC confirmou. */
  protected press(action: PcMediaAction): void {
    tick();
    void this.store.sendMedia(action).then((failure) => {
      if (failure === null) this.nowPlaying()?.refreshSoon(action === 'PREVIOUS');
    });
  }
}
