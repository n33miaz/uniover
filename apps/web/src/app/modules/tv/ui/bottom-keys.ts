import { NgTemplateOutlet } from '@angular/common';
import {
  Component,
  InjectionToken,
  computed,
  effect,
  inject,
  output,
  signal,
  untracked,
} from '@angular/core';
import { TvAccess } from '../data/tv-access';
import { TvPrefs } from '../data/tv-prefs';
import { TvRoundKeys } from '../data/tv-round-keys';
import { TvStore } from '../data/tv-store';
import { TvKind } from '../data/tv-types';
import { KeyButton, vibrate } from '../input/key-button';
import { PressFx } from './press-fx';
import { TvIcon } from './tv-icon';

/** As partes de uma pílula: o botão que aumenta, o nível (ou o rótulo) e o botão que diminui. */
type PillPart = 'more' | 'level' | 'less';

/**
 * Quantos traços ocupam o lugar do número quando o volume não tem leitura: um por algarismo que a TV mostraria. Vale o
 * número de algarismos do último nível lido desta TV nesta visita; sem leitura nenhuma, o do tipo de TV (`byKind`) ou,
 * sem tipo conhecido, `fallback`.
 */
export interface TvVolumeDashes {
  readonly byKind: Partial<Record<TvKind, number>>;
  readonly fallback: number;
}

export const TV_VOLUME_DASHES = new InjectionToken<TvVolumeDashes>('TV_VOLUME_DASHES', {
  providedIn: 'root',
  factory: () => ({ byKind: { android: 2, samsung: 2 }, fallback: 2 }),
});

/** O traço do lugar do número (meia-risca, da largura de um algarismo). */
const VOLUME_DASH = '–';

/**
 * Por baixo do controle: as pílulas de volume e de canal e os botões redondos. Onde ficam as pílulas (uma de cada lado dos
 * botões ou numa fileira acima deles), se o canal e as teclas de mídia aparecem e o tamanho dos botões vêm de Personalizar
 * (`TvPrefs`; o tamanho chega pela variável `--key-scale` do controle). O Teclado não é tela: este bloco só avisa
 * (`openKeyboard`, com o botão tocado) para o controle abrir o painel flutuante.
 */
@Component({
  selector: 'app-tv-bottom-keys',
  imports: [NgTemplateOutlet, KeyButton, PressFx, TvIcon],
  templateUrl: './bottom-keys.html',
  styleUrl: './bottom-keys.css',
})
export class BottomKeys {
  protected readonly store = inject(TvStore);
  protected readonly prefs = inject(TvPrefs);
  protected readonly access = inject(TvAccess);
  /** As colunas dos botões redondos e os extras que completam a grade. */
  protected readonly roundKeys = inject(TvRoundKeys);

  /** Quantas fileiras de botões redondos há: o alinhamento com as pílulas só vale com duas ou mais. */
  protected readonly roundRows = computed(() =>
    Math.ceil(
      (this.roundKeys.base() + this.roundKeys.shown().length) / this.roundKeys.gridColumns(),
    ),
  );

  /**
   * O que o play/pause mostra: ❚❚ (pausar) com a mídia tocando, ▶ (tocar) parada. O agente não informa se a TV está
   * tocando, então o palpite parte de "tocando" (o desenho começa no pausar), troca a cada toque que a TV aceitou e volta
   * ao começo quando o app em foco na TV muda. A tecla enviada é sempre a mesma (`PLAY_PAUSE`).
   */
  protected readonly playing = signal(true);
  /**
   * O mudo ativo, guardado aqui: a TV não informa se está muda. Troca a cada toque aceito, sai quando o volume muda (a TV
   * tira o mudo ao mexer no volume) e quando o app em foco na TV muda.
   */
  protected readonly muted = signal(false);
  protected readonly playPauseLabel = computed(() =>
    this.playing() ? $localize`:@@tv.key.pause:Pausar` : $localize`:@@tv.key.play:Reproduzir`,
  );

  constructor() {
    let lastVolume: number | null = null;
    let lastTv: string | null = null;
    effect(() => {
      const volume = this.volumeRead();
      const tvId = this.store.selectedTv()?.id ?? null;
      untracked(() => {
        if (tvId !== lastTv) lastVolume = null;
        if (volume !== null && lastVolume !== null && volume !== lastVolume) {
          this.volumeMove.set(volume > lastVolume ? 'up' : 'down');
        }
        if (volume !== null) {
          const key = tvId ?? '';
          const digits = String(Math.abs(Math.trunc(volume))).length;
          if (this.digitsSeen().get(key) !== digits) {
            this.digitsSeen.update((seen) => new Map(seen).set(key, digits));
          }
        }
        lastVolume = volume;
        lastTv = tvId;
      });
    });
    let app: string | null | undefined;
    let tvId: string | null | undefined;
    effect(() => {
      const current = this.store.state()?.app ?? null;
      const currentTv = this.store.selectedTv()?.id ?? null;
      untracked(() => {
        if ((app !== undefined && current !== app) || (tvId !== undefined && currentTv !== tvId)) {
          this.playing.set(true);
          this.muted.set(false);
        }
        app = current;
        tvId = currentTv;
      });
    });
  }

  protected playPauseSent(ok: boolean): void {
    if (ok) this.playing.update((value) => !value);
  }

  protected muteSent(ok: boolean): void {
    if (ok) this.muted.update((value) => !value);
  }

  protected volumeSent(ok: boolean): void {
    if (ok) this.muted.set(false);
  }

  /** A engrenagem: abre as configurações da própria TV (o aviso de aberto ou da falha vem do store). */
  protected openSettings(): void {
    if (!this.store.canSend()) return;
    vibrate(this.prefs.vibration());
    void this.store.openSettings('SETTINGS');
  }

  /** Leva o botão tocado: o painel devolve o foco a ele ao fechar (o Safari não foca botão ao toque). */
  readonly openKeyboard = output<HTMLElement>();

  /** As pílulas de volume e canal numa fileira deitada, acima dos botões redondos (Personalizar). */
  protected readonly rowPills = computed(() => this.prefs.pillLayout() === 'row');

  /**
   * As três partes de uma pílula na ordem em que aparecem (e em que o foco passa): em pé, mais em cima e menos embaixo;
   * deitada, menos à esquerda e mais à direita.
   */
  protected readonly pillParts = computed<readonly PillPart[]>(() =>
    this.rowPills() ? ['less', 'level', 'more'] : ['more', 'level', 'less'],
  );

  /** O nível que o agente leu na TV (ou na soundbar). Sem leitura possível o app não inventa um número. */
  private readonly volumeRead = computed(() => this.store.state()?.volume ?? null);
  /** Os passos que a TV confirmou há pouco, para a pílula responder ao toque quando não há nível a mostrar. */
  private readonly volumeSteps = computed(() =>
    this.volumeRead() === null ? this.store.volumeNudge() : 0,
  );
  protected readonly volumeKnown = computed(() => this.volumeRead() !== null);
  protected readonly volumeText = computed(() => {
    const volume = this.volumeRead();
    if (volume !== null) return String(volume);
    const steps = this.volumeSteps();
    if (steps === 0) return '';
    return `${steps > 0 ? '+' : '−'}${Math.abs(steps)}`;
  });
  private readonly dashes = inject(TV_VOLUME_DASHES);
  /** Algarismos do último nível lido, por TV (só nesta visita): o volume que some deixa o mesmo número de traços. */
  private readonly digitsSeen = signal<ReadonlyMap<string, number>>(new Map());
  /** Sem leitura nem toque a mostrar: um traço por algarismo que a TV mostraria. */
  protected readonly volumeDashes = computed(() => {
    const tv = this.store.selectedTv();
    const seen = this.digitsSeen().get(tv?.id ?? '');
    const count =
      seen ?? (tv?.kind ? this.dashes.byKind[tv.kind] : undefined) ?? this.dashes.fallback;
    return VOLUME_DASH.repeat(Math.max(1, count));
  });
  /** Para que lado o número andou no último toque: o novo entra vindo de baixo (subiu) ou de cima (desceu). */
  protected readonly volumeMove = signal<'up' | 'down' | null>(null);
  /** Quanto da pílula de volume se enche (0 a 100); sem nível conhecido fica vazia. */
  protected readonly volumePercent = computed(() => {
    const volume = this.volumeRead();
    return volume === null ? 0 : Math.min(100, Math.max(0, volume));
  });
  protected readonly volumeLabel = computed(() => {
    const volume = this.volumeRead();
    if (volume !== null) return $localize`:@@tv.volume.level:Volume ${volume}:level:`;
    const text = this.volumeText();
    return text === ''
      ? $localize`:@@tv.volume.unread:Volume sem leitura`
      : $localize`:@@tv.volume.nudge:Volume ${text}:steps:`;
  });

  protected askKeyboard(event: Event): void {
    this.openKeyboard.emit(event.currentTarget as HTMLElement);
  }
}
