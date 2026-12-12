import { Component, input } from '@angular/core';

export type TvIconName =
  | 'back'
  | 'arrow-back'
  | 'home'
  | 'menu'
  | 'mute'
  | 'play-pause'
  | 'keyboard'
  | 'power'
  | 'touchpad'
  | 'up'
  | 'down'
  | 'left'
  | 'right'
  | 'plus'
  | 'minus'
  | 'previous'
  | 'next'
  | 'media-previous'
  | 'media-next'
  | 'media-play'
  | 'media-pause'
  | 'input'
  | 'play'
  | 'pause'
  | 'stop'
  | 'rewind'
  | 'forward'
  | 'grid'
  | 'apps'
  | 'more'
  | 'refresh'
  | 'rename'
  | 'close'
  | 'search'
  | 'clean'
  | 'check'
  | 'clock'
  | 'tune'
  | 'wifi'
  | 'info'
  | 'settings'
  | 'sleep'
  | 'moon'
  | 'speaker'
  | 'tv';

// Um conjunto só (24x24): traço de 2, pontas e junções arredondadas, cantos de 2 a 3 px e o miolo nos 20 px do meio.
// Decorativos: o texto do botão é que informa. Os círculos do sistema do TV Livre na TV (`settings`, `wifi`, `input`,
// `sleep`) usam exatamente estes caminhos nos `ic_*.xml` do launcher: o teste do launcher confere que são iguais, para
// os dois lados nunca divergirem (por isso continuam numa linha só, como string).

/** O alto-falante dos ícones de som: o mesmo corpo no som ligado (`speaker`) e no mudo (`mute`). */
const SPEAKER = 'M4 9.5v5h3.5l4.5 3.8V5.7L7.5 9.5z';
/** Um quadrado de 6,5 com cantos de 2 a partir de (x, y): as quatro peças de `apps`. */
const tile = (x: number, y: number) =>
  `M${x + 2} ${y}h2.5a2 2 0 0 1 2 2v2.5a2 2 0 0 1-2 2H${x + 2}a2 2 0 0 1-2-2V${y + 2}a2 2 0 0 1 2-2z`;
/** Um disco de raio `r` em (x, y), desenhado como dois arcos (cheio pela cor do traço). */
const dot = (x: number, y: number, r: number) =>
  `M${x - r} ${y}a${r} ${r} 0 1 0 ${2 * r} 0 ${r} ${r} 0 1 0-${2 * r} 0`;
/** Uma barra do pausar: 3,8 x 14 com cantos de 1,4. */
const bar = (x: number) =>
  `M${x + 1.4} 5h1a1.4 1.4 0 0 1 1.4 1.4v11.2a1.4 1.4 0 0 1-1.4 1.4h-1a1.4 1.4 0 0 1-1.4-1.4V6.4A1.4 1.4 0 0 1 ${x + 1.4} 5z`;

/** O desenho que só tem miolo, sem traço (a lua do Modo Dormir, igual à do launcher). */
const SOLID: ReadonlySet<TvIconName> = new Set<TvIconName>(['sleep']);

/** O traço de cada ícone (vazio quando o desenho é só miolo). */
const PATHS: Record<TvIconName, string> = {
  // A volta da TV: a seta que faz a curva (a seta reta, `arrow-back`, é a do cabeçalho, de volta ao Início).
  back: 'M9 14L4.5 9.5 9 5 M4.5 9.5H14a5.5 5.5 0 0 1 0 11h-3',
  'arrow-back': 'M19 12H5 M11 6l-6 6 6 6',
  // A casa: telhado com cantos arredondados, corpo e a porta.
  home: 'M3.8 11.2L12 3.9l8.2 7.3 M5.8 9.6v8.9A1.5 1.5 0 0 0 7.3 20h9.4a1.5 1.5 0 0 0 1.5-1.5V9.6 M10 20v-4.4a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1V20',
  menu: 'M4 6.5h16 M4 12h16 M4 17.5h16',
  mute: `${SPEAKER} M16 9.5l4.5 5 M20.5 9.5l-4.5 5`,
  'play-pause': 'M4 5l8 7-8 7z M15 5v14 M20 5v14',
  keyboard:
    'M5.5 6h13a3 3 0 0 1 3 3v6a3 3 0 0 1-3 3h-13a3 3 0 0 1-3-3V9a3 3 0 0 1 3-3z M6.5 10h.01 M10 10h.01 M14 10h.01 M17.5 10h.01 M8 14h8',
  power: 'M12 3.5V11 M7.2 6.6a7.5 7.5 0 1 0 9.6 0',
  touchpad: 'M6 5h12a3 3 0 0 1 3 3v8a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3V8a3 3 0 0 1 3-3z M9 15.5h6',
  up: 'M6 14.5l6-6 6 6',
  down: 'M6 9.5l6 6 6-6',
  left: 'M14.5 6l-6 6 6 6',
  right: 'M9.5 6l6 6-6 6',
  plus: 'M12 5v14 M5 12h14',
  minus: 'M5 12h14',
  previous: 'M7 5v14 M19 5l-9 7 9 7z',
  next: 'M17 5v14 M5 5l9 7-9 7z',
  input: 'M4 12h12 M12 7l5 5-5 5 M20 4v16',
  play: 'M7 4l12 8-12 8z',
  // Mídia do controle (anterior, tocar, pausar, próxima): o miolo é cheio (ver `FILLS`), com o mesmo traço arredondado.
  'media-previous': 'M6.5 6.5v11',
  'media-next': 'M17.5 6.5v11',
  'media-play': '',
  'media-pause': '',
  pause: 'M8 5v14 M16 5v14',
  stop: 'M8 6h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2z',
  rewind: 'M11 5L3 12l8 7z M21 5l-8 7 8 7z',
  forward: 'M13 5l8 7-8 7z M3 5l8 7-8 7z',
  // Nove pontos: "Mais botões" (cheios, ver `FILLS`).
  grid: '',
  apps: `${tile(4, 4)} ${tile(13.5, 4)} ${tile(4, 13.5)} ${tile(13.5, 13.5)}`,
  // Três pontos na vertical (o botão de opções do cabeçalho), cheios: ver `FILLS`.
  more: '',
  refresh: 'M20 12a8 8 0 1 1-2.3-5.7 M20 4v5h-5',
  rename: 'M4 20h4L19 9l-4-4L4 16z M13 7l4 4',
  close: 'M6 6l12 12 M18 6L6 18',
  search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14z M21 21l-5-5',
  clean:
    'M11 4l1.7 4.8 4.8 1.7-4.8 1.7L11 17l-1.7-4.8-4.8-1.7 4.8-1.7z M18.5 15.5l.8 1.9 1.7.8-1.7.8-.8 1.9-.8-1.9-1.9-.8 1.9-.8z',
  check: 'M5 12.5l4.5 4.5L19 7.5',
  clock: 'M12 7.5V12l3 2 M20.5 12a8.5 8.5 0 1 1-17 0 8.5 8.5 0 0 1 17 0z',
  // Dois controles deslizantes: Personalizar.
  tune: `M4 7h8 M16 7h4 M4 17h4 M12 17h8 ${dot(14, 7, 2)} ${dot(10, 17, 2)}`,
  // Três arcos e um ponto: a rede da TV.
  wifi: 'M2 9a15 15 0 0 1 20 0 M5.5 12.5a10 10 0 0 1 13 0 M9 16a5 5 0 0 1 6 0 M12 19.5h.01',
  // Um círculo com o "i": o guia de quando a internet cai (o mesmo desenho `info` dos Ajustes, em contorno). Não repete o
  // wifi, que é da "Rede".
  info: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z M12 11v5.5 M12 7.7h.01',
  // Uma engrenagem: as configurações da TV (também a tecla redonda que as abre).
  settings:
    'M12 8.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7z M19.4 13.5a7.5 7.5 0 0 0 0-3l1.9-1.5-2-3.4-2.3.9a7.5 7.5 0 0 0-2.6-1.5L14 2.5h-4l-.4 2.5a7.5 7.5 0 0 0-2.6 1.5l-2.3-.9-2 3.4 1.9 1.5a7.5 7.5 0 0 0 0 3l-1.9 1.5 2 3.4 2.3-.9a7.5 7.5 0 0 0 2.6 1.5l.4 2.5h4l.4-2.5a7.5 7.5 0 0 0 2.6-1.5l2.3.9 2-3.4z',
  // A lua do Modo Dormir (cheia). O círculo Dormir do TV Livre na TV usa este mesmo desenho (`ic_sleep.xml`).
  sleep: 'M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z',
  // A mesma lua em contorno, no traço do conjunto: a opção Modo dormir da janela de desligar.
  moon: 'M19.5 14.2A7.8 7.8 0 0 1 9.8 4.5a7.8 7.8 0 1 0 9.7 9.7z',
  // O alto-falante com as ondas: o som ligado (o mudo é o mesmo corpo cortado).
  speaker: `${SPEAKER} M15.8 9.3a4 4 0 0 1 0 5.4 M18.7 6.6a8 8 0 0 1 0 10.8`,
  // Uma tela com o pé: serve aos estados em que a TV só é vista (sem controle) ou nem isso (sem acesso).
  tv: 'M6 4.5h12a3 3 0 0 1 3 3V14a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3V7.5a3 3 0 0 1 3-3z M8 20.5h8 M12 17v3.5',
};

/** O miolo cheio de cada ícone que o tem (pinta com a cor do traço e leva o mesmo traço por fora). */
const FILLS: Partial<Record<TvIconName, string>> = {
  'media-previous': 'M17.5 7.2v9.6L10 12z',
  'media-next': 'M6.5 7.2v9.6L14 12z',
  'media-play': 'M8 5.6v12.8L18.4 12z',
  'media-pause': `${bar(6.5)} ${bar(13.7)}`,
  more: `${dot(12, 5.5, 1.25)} ${dot(12, 12, 1.25)} ${dot(12, 18.5, 1.25)}`,
  grid: [6, 12, 18].flatMap((y) => [6, 12, 18].map((x) => dot(x, y, 1.1))).join(' '),
};

@Component({
  selector: 'app-tv-icon',
  template: `
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      [attr.stroke-width]="solid() ? 0 : 2"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      @if (solid()) {
        <path class="fill" fill="currentColor" [attr.d]="path()" />
      } @else {
        @if (path()) {
          <path [attr.d]="path()" />
        }
        @if (fill(); as fill) {
          <path class="fill" fill="currentColor" [attr.d]="fill" />
        }
      }
    </svg>
  `,
  styles: `
    :host {
      display: inline-flex;
      width: 1.5em;
      height: 1.5em;
    }
    svg {
      width: 100%;
      height: 100%;
      overflow: visible;
    }
  `,
})
export class TvIcon {
  readonly name = input.required<TvIconName>();

  protected path(): string {
    return PATHS[this.name()];
  }

  protected fill(): string | null {
    return FILLS[this.name()] ?? null;
  }

  protected solid(): boolean {
    return SOLID.has(this.name());
  }
}
