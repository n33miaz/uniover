import {
  DestroyRef,
  InjectionToken,
  computed,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import { TvStore } from './tv-store';
import type { TvKind } from './tv-types';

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

/**
 * Com o som saindo por uma soundbar ou pelo HDMI, algumas TVs informam sempre o mesmo número. Depois de `rounds` rodadas de
 * toques aceitos no mais ou no menos sem que ele mude (cada rodada termina `settleMs` depois do último toque), o número deixa
 * de aparecer, até a TV informar outro.
 */
export interface TvVolumeStill {
  readonly settleMs: number;
  readonly rounds: number;
}

export const TV_VOLUME_STILL = new InjectionToken<TvVolumeStill>('TV_VOLUME_STILL', {
  providedIn: 'root',
  factory: () => ({ settleMs: 4_000, rounds: 3 }),
});

/** O traço do lugar do número (meia-risca, da largura de um algarismo). */
const VOLUME_DASH = '–';

/**
 * What a volume pill shows and remembers: the level the TV told, the dashes in its place, the mute and which way the number
 * moved. Each place that draws a pill has its own.
 *
 * Create it in the injection context of the component that draws the pill.
 */
export class TvVolumeView {
  private readonly store = inject(TvStore);

  /**
   * O mudo ativo, guardado aqui: a TV não informa se está muda. Troca a cada toque aceito, sai quando o volume muda (a TV
   * tira o mudo ao mexer no volume) e quando o app em foco na TV muda.
   */
  readonly muted = signal(false);

  /**
   * O nível que o agente leu na TV (ou na soundbar). Sem leitura possível o app não inventa um número nem mostra os passos
   * tocados (o "+1" saiu a pedido do dono): ficam os traços, e o toque responde na própria tecla.
   */
  private readonly read = computed(() => {
    const level = this.told();
    const still = this.stillAt();
    const stopped = still?.level === level && still.tv === (this.store.selectedTv()?.id ?? null);
    return stopped ? null : level;
  });
  private readonly told = computed(() => this.store.state()?.volume ?? null);
  private readonly still = inject(TV_VOLUME_STILL);
  /** O número que as teclas não moveram, e de qual TV: ele não aparece enquanto for o mesmo. */
  private readonly stillAt = signal<{ tv: string | null; level: number } | null>(null);
  private stillRounds = 0;
  private round: { readonly from: number | null; readonly ways: Set<1 | -1> } | null = null;
  private roundTimer: ReturnType<typeof setTimeout> | undefined;
  readonly known = computed(() => this.read() !== null);
  readonly text = computed(() => {
    const volume = this.read();
    return volume === null ? '' : String(volume);
  });
  private readonly dashCounts = inject(TV_VOLUME_DASHES);
  /** Algarismos do último nível lido, por TV (só nesta visita): o volume que some deixa o mesmo número de traços. */
  private readonly digitsSeen = signal<ReadonlyMap<string, number>>(new Map());
  /** Sem leitura nem toque a mostrar: um traço por algarismo que a TV mostraria. */
  readonly dashes = computed(() => {
    const tv = this.store.selectedTv();
    const seen = this.digitsSeen().get(tv?.id ?? '');
    const count =
      seen ?? (tv?.kind ? this.dashCounts.byKind[tv.kind] : undefined) ?? this.dashCounts.fallback;
    return VOLUME_DASH.repeat(Math.max(1, count));
  });
  /** Para que lado o número andou no último toque: o novo entra vindo de baixo (subiu) ou de cima (desceu). */
  readonly move = signal<'up' | 'down' | null>(null);
  /** Quanto da pílula de volume se enche (0 a 100); sem nível conhecido fica vazia. */
  readonly percent = computed(() => {
    const volume = this.read();
    return volume === null ? 0 : Math.min(100, Math.max(0, volume));
  });
  readonly label = computed(() => {
    const volume = this.read();
    return volume !== null
      ? $localize`:@@tv.volume.level:Volume ${volume}:level:`
      : $localize`:@@tv.volume.unread:Volume sem leitura`;
  });

  /** Por que há traços no lugar do número, em uma frase; nada enquanto o estado ainda carrega. */
  readonly why = computed(() =>
    this.known() || this.store.stateLoading()
      ? null
      : $localize`:@@tv.volume.untold:A TV não informou o volume.`,
  );

  constructor() {
    inject(DestroyRef).onDestroy(() => clearTimeout(this.roundTimer));
    let lastVolume: number | null = null;
    let lastTv: string | null = null;
    effect(() => {
      const volume = this.read();
      const tvId = this.store.selectedTv()?.id ?? null;
      untracked(() => {
        if (tvId !== lastTv) {
          lastVolume = null;
          clearTimeout(this.roundTimer);
          this.round = null;
          this.stillRounds = 0;
        }
        if (volume !== null && lastVolume !== null && volume !== lastVolume) {
          this.move.set(volume > lastVolume ? 'up' : 'down');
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
          this.muted.set(false);
        }
        app = current;
        tvId = currentTv;
      });
    });
  }

  muteSent(ok: boolean): void {
    if (ok) this.muted.update((value) => !value);
  }

  sent(ok: boolean, way: 1 | -1): void {
    if (!ok) return;
    this.muted.set(false);
    this.round ??= { from: this.told(), ways: new Set() };
    this.round.ways.add(way);
    clearTimeout(this.roundTimer);
    this.roundTimer = setTimeout(() => this.endRound(), this.still.settleMs);
  }

  /** Os toques assentaram: o número que eles não moveram, longe do fim da escala, não é o do som que se ouve. */
  private endRound(): void {
    const round = this.round;
    this.round = null;
    const level = this.told();
    if (!round || level === null) return;
    if (level !== round.from) {
      this.stillRounds = 0;
      return;
    }
    // Aumentar e diminuir na mesma rodada se anulam, e no fim da escala não há para onde ir.
    if (round.ways.size > 1 || level === (round.ways.has(1) ? 100 : 0)) return;
    this.stillRounds++;
    if (this.stillRounds >= this.still.rounds) {
      this.stillAt.set({ tv: this.store.selectedTv()?.id ?? null, level });
    }
  }
}
