import { NgTemplateOutlet } from '@angular/common';
import {
  Component,
  InjectionToken,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { TvAccess } from '../data/tv-access';
import { TvPrefs } from '../data/tv-prefs';
import { TvRoundKeys } from '../data/tv-round-keys';
import { TV_SWATCH_COLORS } from '../data/tv-extras';
import { TvStore } from '../data/tv-store';
import { TvKind } from '../data/tv-types';
import { TvVolumeView } from '../data/tv-volume-view';
import { KeyButton, vibrate } from '../input/key-button';
import { PressFx, PressFxKind } from '../../../shared/ui/press-fx';
import { TvIcon, TvIconName } from '../../../shared/ui/tv-icon';
import { InputButton } from './input-button';
import { TV_QUICK_LIGHT } from './quick-light';

export { TV_VOLUME_DASHES } from '../data/tv-volume-view';

/** As partes de uma pílula: o botão que aumenta, o nível (ou o rótulo) e o botão que diminui. */
type PillPart = 'more' | 'level' | 'less';

/**
 * A animação do ícone ao tocar o mais e o menos do volume. Os dois usam a do menos (o ícone afunda e volta, sem girar), a
 * pedido do dono.
 */
export interface TvVolumePressFx {
  readonly more: PressFxKind;
  readonly less: PressFxKind;
}

export const TV_VOLUME_PRESS_FX = new InjectionToken<TvVolumePressFx>('TV_VOLUME_PRESS_FX', {
  providedIn: 'root',
  factory: () => ({ more: 'minus', less: 'minus' }),
});

/**
 * Os tipos de TV em que a tecla Menu abre as configurações: lá a engrenagem a envia quando o agente não sabe abrir as
 * configurações direto. No Roku a tecla Menu vira a de opções (*), que abre outra coisa: ali a engrenagem fica apagada
 * até o agente saber abri-las. Sem tipo conhecido (agente fora do ar) vale a tecla Menu, como antes.
 */
export const TV_MENU_OPENS_SETTINGS = new InjectionToken<ReadonlySet<TvKind>>(
  'TV_MENU_OPENS_SETTINGS',
  { providedIn: 'root', factory: () => new Set<TvKind>(['android', 'samsung']) },
);

/**
 * Os desenhos das teclas Início, Voltar e Configurações. O padrão são os de hoje; as opções em estudo (`home-a1`,
 * `back-3`, `gear-2` e as outras de `TvIcon`) entram aqui quando o dono escolher.
 */
export interface TvKeyIcons {
  readonly home: TvIconName;
  readonly back: TvIconName;
  readonly gear: TvIconName;
}

export const TV_KEY_ICONS = new InjectionToken<TvKeyIcons>('TV_KEY_ICONS', {
  providedIn: 'root',
  factory: () => ({ home: 'home', back: 'back', gear: 'gear' }),
});

/**
 * Por baixo do controle: as pílulas de volume e de canal e os botões redondos. Onde ficam as pílulas (uma de cada lado dos
 * botões ou numa fileira acima deles), se o canal e as teclas de mídia aparecem e o tamanho dos botões vêm de Personalizar
 * (`TvPrefs`; o tamanho chega pela variável `--key-scale` do controle). O Teclado não é tela: este bloco só avisa
 * (`openKeyboard`, com o botão tocado) para a página abrir a barra dele, ou fechar a que está aberta.
 */
@Component({
  selector: 'app-tv-bottom-keys',
  imports: [InputButton, NgTemplateOutlet, KeyButton, PressFx, TvIcon],
  templateUrl: './bottom-keys.html',
  styleUrls: ['./bottom-keys.css', './pill-light.css'],
})
export class BottomKeys {
  protected readonly store = inject(TvStore);
  protected readonly prefs = inject(TvPrefs);
  protected readonly access = inject(TvAccess);
  /** As colunas dos botões redondos e os extras que completam a grade. */
  protected readonly roundKeys = inject(TvRoundKeys);
  /** O nível, os traços e o mudo da pílula de volume. */
  protected readonly volume = new TvVolumeView();
  protected readonly volumeFx = inject(TV_VOLUME_PRESS_FX);
  protected readonly keyIcons = inject(TV_KEY_ICONS);
  /** A luz curta das setas, também nas duas pílulas (toque, passar do mouse e foco). */
  protected readonly quick = inject(TV_QUICK_LIGHT);
  protected readonly swatches = TV_SWATCH_COLORS;
  private readonly menuOpensSettings = inject(TV_MENU_OPENS_SETTINGS);

  /**
   * A engrenagem envia a tecla Menu (quando o agente não abre as configurações direto) só onde ela as abre; nas outras
   * TVs ela fica apagada em vez de abrir outra coisa.
   */
  protected readonly gearSendsMenu = computed(() => {
    const kind = this.store.selectedTv()?.kind ?? null;
    return kind === null || this.menuOpensSettings.has(kind);
  });

  /**
   * A barra do Teclado está aberta (quem a abre informa): a tecla fica com o fundo destacado até ela fechar,
   * também quando a barra abriu pelo endereço (`/tv/teclado`) e não pelo toque.
   */
  readonly keyboardOpen = input(false);
  private readonly keyboardKey = viewChild('keyboardKey', { read: PressFx });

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
  protected readonly playPauseLabel = computed(() =>
    this.playing() ? $localize`:@@tv.key.pause:Pausar` : $localize`:@@tv.key.play:Reproduzir`,
  );

  constructor() {
    // A barra fechou: a luz do toque no Teclado apaga junto, mesmo antes do fim do `holdMs`.
    let wasOpen = false;
    effect(() => {
      const open = this.keyboardOpen();
      if (wasOpen && !open) untracked(() => this.keyboardKey()?.unlight());
      wasOpen = open;
    });
    let app: string | null | undefined;
    let tvId: string | null | undefined;
    effect(() => {
      const current = this.store.state()?.app ?? null;
      const currentTv = this.store.selectedTv()?.id ?? null;
      untracked(() => {
        if ((app !== undefined && current !== app) || (tvId !== undefined && currentTv !== tvId)) {
          this.playing.set(true);
        }
        app = current;
        tvId = currentTv;
      });
    });
  }

  protected playPauseSent(ok: boolean): void {
    if (ok) this.playing.update((value) => !value);
  }

  /** A engrenagem: abre as configurações da própria TV (o aviso de aberto ou da falha vem do store). */
  protected openSettings(): void {
    if (!this.store.canSend()) return;
    vibrate(this.prefs.vibration());
    void this.store.openSettings('SETTINGS');
  }

  /** Leva o botão tocado: a página devolve o foco a ele ao fechar (o Safari não foca botão ao toque). */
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

  protected askKeyboard(event: Event): void {
    this.openKeyboard.emit(event.currentTarget as HTMLElement);
  }
}
