import { Component, ElementRef, computed, inject, signal, viewChild } from '@angular/core';
import { InView, prefersCalm } from './in-view';
import { LandingPhone } from './landing-phone';

type TvKey = 'up' | 'down' | 'left' | 'right' | 'ok' | 'back';

const COLUMNS = 3;
/** Para onde cada tecla inclina o celular, em graus (x, y). */
const TILT: Record<TvKey, readonly [number, number]> = {
  up: [14, 0],
  down: [-14, 0],
  left: [0, -18],
  right: [0, 18],
  ok: [0, 0],
  back: [0, 0],
};
const KEYS: Readonly<Record<string, TvKey>> = {
  ArrowUp: 'up',
  ArrowDown: 'down',
  ArrowLeft: 'left',
  ArrowRight: 'right',
  Escape: 'back',
  Backspace: 'back',
};

/** As setas do celular andam por uma TV desenhada: OK abre o app em foco, Voltar fecha. Nada sai desta página. */
@Component({
  selector: 'app-landing-tv-scene',
  imports: [LandingPhone],
  templateUrl: './tv-scene.html',
  styleUrls: ['./scene.css', './tv-scene.css'],
  providers: [InView],
  host: { '(keydown)': 'onKey($event)' },
})
export class TvScene {
  protected readonly view = inject(InView);
  protected readonly apps = [
    $localize`:@@landing.tv.movies:Filmes`,
    $localize`:@@landing.tv.series:Séries`,
    $localize`:@@landing.tv.music:Música`,
    $localize`:@@landing.tv.sports:Esportes`,
    $localize`:@@landing.tv.kids:Infantil`,
    $localize`:@@landing.tv.photos:Fotos`,
  ];
  /** A marca de cada bloco, das imagens que a tela da TV já usa; sem marca no projeto (Fotos), o bloco fica liso. */
  protected readonly logos: readonly (string | null)[] = [
    '/tv/app-icons/prime-video.png',
    '/tv/app-icons/netflix.png',
    '/tv/app-icons/spotify.png',
    '/tv/app-icons/globoplay.png',
    '/tv/app-icons/disney-plus.png',
    null,
  ];
  protected readonly arrows: readonly { key: TvKey; label: string }[] = [
    { key: 'up', label: $localize`:@@landing.tv.up:Cima` },
    { key: 'left', label: $localize`:@@landing.tv.left:Esquerda` },
    { key: 'right', label: $localize`:@@landing.tv.right:Direita` },
    { key: 'down', label: $localize`:@@landing.tv.down:Baixo` },
  ];
  protected readonly focus = signal(0);
  protected readonly open = signal(false);
  protected readonly tilt = signal<readonly [number, number]>([0, 0]);
  protected readonly row = computed(() => Math.floor(this.focus() / COLUMNS));
  protected readonly column = computed(() => this.focus() % COLUMNS);
  protected readonly status = computed(() => {
    const app = this.apps[this.focus()];
    return this.open()
      ? $localize`:@@landing.tv.opened:Aberto: ${app}:app:`
      : $localize`:@@landing.tv.focused:Em foco: ${app}:app:`;
  });
  private readonly wave = viewChild.required<ElementRef<HTMLElement>>('wave');

  constructor() {
    this.view.demo(
      () => this.press('right'),
      () => this.press('down'),
      () => this.press('ok'),
      () => this.press('back'),
      () => this.press('left'),
      () => this.press('up'),
    );
  }

  protected onKey(event: KeyboardEvent): void {
    const key = KEYS[event.key];
    if (!key) return;
    event.preventDefault();
    this.press(key);
  }

  protected press(key: TvKey): void {
    this.signal(key);
    if (key === 'back') this.open.set(false);
    if (this.open()) return;
    if (key === 'ok') this.open.set(true);
    if (key === 'up' && this.row() > 0) this.focus.update((at) => at - COLUMNS);
    if (key === 'down' && this.row() === 0) this.focus.update((at) => at + COLUMNS);
    if (key === 'left' && this.column() > 0) this.focus.update((at) => at - 1);
    if (key === 'right' && this.column() < COLUMNS - 1) this.focus.update((at) => at + 1);
  }

  /** O celular inclina para o lado da tecla e solta uma onda na direção da TV. */
  private signal(key: TvKey): void {
    if (prefersCalm()) return;
    this.tilt.set(TILT[key]);
    setTimeout(() => this.tilt.set([0, 0]), 180);
    this.wave().nativeElement.animate?.(
      [
        { opacity: 0.9, transform: 'scale(0.3)' },
        { opacity: 0, transform: 'scale(1.6)' },
      ],
      { duration: 600, easing: 'ease-out' },
    );
  }
}
