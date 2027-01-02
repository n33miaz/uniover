import { Component, InjectionToken, computed, inject, input, signal } from '@angular/core';
import {
  APP_SYMBOLS,
  AppIconSubject,
  fallbackGlyph,
  fallbackHue,
  fallbackSymbol,
  iconSource,
  knownAppIcon,
  systemAppGlyph,
} from './app-icon-source';
import { TvIcon } from '../../../shared/ui/tv-icon';
import {
  IconPixelReader,
  cachedIconFit,
  fitFromImage,
  readIconPixels,
  rememberIconFit,
} from './app-icon-fit';
import { knownApp } from '../data/tv-suggestions';
import { shortcutLabel } from '../data/tv-types';

/** Como o azulejo lê os pixels de um ícone carregado; os testes põem um leitor de mentira (o jsdom não tem canvas). */
export const ICON_PIXEL_READER = new InjectionToken<IconPixelReader>('ICON_PIXEL_READER', {
  providedIn: 'root',
  factory: () => readIconPixels,
});

/**
 * Quantos quadros de pintura uma leitura sem tinta espera para valer. O WebKit às vezes avisa que a imagem carregou antes de
 * conseguir desenhá-la no canvas: a leitura sai toda transparente e, no quadro seguinte, já sai certa.
 */
export const BLANK_RECHECKS = 3;

/**
 * Azulejo quadrado de cantos arredondados com o ícone de um app da TV. Todos têm o mesmo tamanho e o mesmo formato, e o
 * ícone enche o azulejo de ponta a ponta (`cover`, sem folga). A margem que o próprio ícone traz (uma faixa transparente
 * ou uma moldura de uma cor só) é medida uma vez, quando a imagem carrega, e aparada só com CSS (um `transform` sobre a
 * imagem). A imagem não ganha fundo nem fio: onde o ícone é transparente aparece o que está atrás, igual nos atalhos da
 * TV e no TV Livre. Se a medida não é possível (sem canvas, imagem estranha), o ícone aparece em `cover` simples, sem
 * erro. O que não é quadrado (um banner 16:9 antigo) é centralizado e cortado
 * pelos lados quando neles só há placa; senão a janela vai até o desenho, ou a imagem aparece inteira. Sem ícone (ou se a imagem falhar), mostra um símbolo do tipo de
 * app sobre uma cor estável do pacote, com a inicial ou, com `showName`, o nome dele embaixo (ver o input). Um app do sistema da TV (Configurações) mostra o desenho do
 * UniOver sobre a placa dos círculos do sistema, o mesmo da TV. A borda é a mesma para todo app e não depende do que o
 * azulejo mostra: o azulejo não desenha fio nem contorno (`--tile-edge` só existe para quem o coloca pedir um), então um
 * app com transparência não ganha um brilho na borda do desenho que os outros não têm. É decorativo: quem o usa dá o
 * nome ao botão (`aria-label` ou o texto ao lado). O tamanho vem da variável `--tile`, definida por quem o usa.
 */
@Component({
  selector: 'app-tv-app-icon',
  templateUrl: './app-icon.html',
  styleUrl: './app-icon.css',
  imports: [TvIcon],
  host: {
    '[class.system]': 'systemGlyph() !== null',
    '[class.whole]': 'showsWhole() || fitsWhole()',
    '[style.--tile-pad]': "fitsWhole() ? '0px' : null",
  },
})
export class AppIcon {
  readonly shortcut = input.required<AppIconSubject>();
  /** Em listas longas que rolam (o painel Apps), a imagem só carrega perto da tela; a fileira de cima é sempre imediata. */
  readonly lazy = input(false);
  /**
   * Sem ícone, o azulejo escreve o nome do app no lugar da inicial, embaixo do símbolo. Ligado só onde nada mais mostra o nome: a fileira de
   * atalhos do controle é só ícones, e um "B" sozinho não diz qual app é. No painel Apps e no seletor o nome está logo
   * ao lado do azulejo, então a inicial basta (e o azulejo fica sem texto).
   */
  readonly showName = input(false);
  /** O logo inteiro, com folga e sem aparo, em vez de encher o azulejo. Só muda quem mostra a imagem do app. */
  readonly whole = input(false);

  private readonly readPixels = inject(ICON_PIXEL_READER);

  /** O ícone cuja imagem falhou ao carregar: vale só para ele, então um ícone novo do mesmo app tenta de novo. */
  private readonly failed = signal<string | null>(null);
  /** Sobe a cada medida feita: o cache em memória não é um signal, e este faz o ajuste reler o que ele guarda. */
  private readonly measured = signal(0);

  /** App do sistema da TV (Configurações): o desenho do UniOver, igual ao círculo do TV Livre, no lugar da arte da TV. */
  protected readonly systemGlyph = computed(() => systemAppGlyph(this.shortcut().package));

  private readonly declared = computed(
    () => iconSource(this.shortcut().iconDataUri) ?? knownAppIcon(this.shortcut()),
  );

  /** O ajuste do ícone declarado: `null` até ele ser medido (ou se não deu para medir). Um ícone já medido vem na hora. */
  private readonly measuredFit = computed(() => {
    const uri = this.declared();
    this.measured();
    return uri ? (cachedIconFit(uri) ?? null) : null;
  });

  /**
   * A imagem a mostrar. Nunca um azulejo vazio: sem imagem, com imagem que falhou ao carregar ou com imagem sem tinta
   * nenhuma (toda transparente), vale o azulejo desenhado (`null` aqui).
   */
  protected readonly source = computed(() => {
    const uri = this.declared();
    return uri && uri !== this.failed() && this.measuredFit()?.blank !== true ? uri : null;
  });

  protected readonly showsWhole = computed(
    () => this.whole() && this.systemGlyph() === null && this.source() !== null,
  );

  /** O recorte da margem; com o logo inteiro não há recorte. */
  protected readonly fit = computed(() =>
    this.source() && !this.whole() ? this.measuredFit() : null,
  );

  /** O recorte foi medido na imagem inteira (uma imagem comprida): ela entra toda no azulejo, sem a folga de `whole`. */
  protected readonly fitsWhole = computed(() => this.fit()?.contain === true);

  /**
   * Marca conhecida sem ícone: a reserva usa uma cor parecida com a da marca (e a tinta que contrasta com ela), nunca
   * um logotipo. Os demais apps ficam com a cor estável do pacote.
   */
  protected readonly brand = computed(() =>
    knownApp(this.shortcut().package, this.shortcut().tvLabel),
  );
  /** O desenho do tipo de app: o azulejo sem ícone nunca é só texto. */
  protected readonly symbol = computed(() => APP_SYMBOLS[fallbackSymbol(this.shortcut())]);
  protected readonly hue = computed(() =>
    this.brand() ? 'brand' : `hue-${fallbackHue(this.shortcut().package)}`,
  );
  protected readonly glyph = computed(() => this.brand()?.mark ?? fallbackGlyph(this.shortcut()));
  /**
   * O que o azulejo de reserva escreve embaixo do símbolo: a inicial (ou a marca) de sempre ou, com `showName`, o nome inteiro do app — o
   * mesmo nome que o botão tem, inclusive o "Atalho n" de quem não tem nome. Nunca uma letra solta sem sentido.
   */
  protected readonly fallbackText = computed(() =>
    this.showName() ? shortcutLabel(this.shortcut()) : this.glyph(),
  );
  protected readonly fallbackClass = computed(
    () => `${this.hue()}${this.showName() ? ' named' : ''}`,
  );

  protected markFailed(uri: string): void {
    this.failed.set(uri);
  }

  /** A imagem carregou: mede uma única vez por ícone (a lista toda reaproveita o resultado guardado). */
  protected measure(event: Event, uri: string): void {
    this.measureImage(event.target as HTMLImageElement, uri, BLANK_RECHECKS);
  }

  /** Uma leitura sem tinta só vale depois de repetida em `rechecks` quadros; até lá a imagem segue na tela. */
  private measureImage(image: HTMLImageElement, uri: string, rechecks: number): void {
    if (cachedIconFit(uri) === undefined) {
      const fit = fitFromImage(image, this.readPixels);
      if (fit?.blank && rechecks > 0) {
        requestAnimationFrame(() => this.measureImage(image, uri, rechecks - 1));
        return;
      }
      rememberIconFit(uri, fit);
    }
    this.measured.update((count) => count + 1);
  }
}
