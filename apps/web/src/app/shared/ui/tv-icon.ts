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
  | 'grip'
  | 'arrow-up'
  | 'arrow-down'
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
  | 'clock-animated'
  | 'tune'
  | 'wifi'
  | 'info'
  | 'settings'
  | 'gear'
  | 'sleep'
  | 'moon'
  | 'speaker'
  | 'tv'
  | `home-${TvHomeStyle}`
  | `back-${TvBackStyle}`
  | `gear-${TvGearStyle}`;

/** Casinhas em estudo para a tecla Início (a A e as variações dela, todas de cantos redondos). */
export type TvHomeStyle = 'a' | 'a1' | 'a2' | 'a3' | 'a4' | 'a5' | 'a6';
/** Estilos em estudo para a tecla Voltar. */
export type TvBackStyle = '1' | '2' | '3' | '4' | '5';
/** Engrenagens em estudo: todos os dentes iguais e redondos. */
export type TvGearStyle = '1' | '2' | '3' | '4';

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

/**
 * Uma engrenagem de `n` dentes iguais e redondos, com o furo do meio: o raio médio `r` sobe e desce `amp` numa onda
 * achatada (`k` mais alto, dente mais quadrado; perto de 1, uma flor sem canto nenhum).
 */
function roundGear(n: number, r: number, amp: number, k: number, hole: number): string {
  const points = Array.from({ length: 240 }, (_, i) => {
    const a = (i * Math.PI) / 120;
    const radius = r + (amp * Math.tanh(k * Math.cos(n * a))) / Math.tanh(k);
    return `${(12 + radius * Math.sin(a)).toFixed(2)} ${(12 - radius * Math.cos(a)).toFixed(2)}`;
  });
  return `M${points.join('L')}z ${dot(12, 12, hole)}`;
}

// A casinha A (beiral e porta em arco) e as variações dela: o telhado, as paredes e a porta da A1 se repetem.
const ROOF = 'M2.5 11.2L10.9 4.3a1.7 1.7 0 0 1 2.2 0l8.4 6.9';
const WALLS = 'M5 9.6v9.2a1.7 1.7 0 0 0 1.7 1.7h10.6a1.7 1.7 0 0 0 1.7-1.7V9.6';
const DOOR = 'M10 20.5v-3.8a2 2 0 0 1 4 0v3.8';
const BODY = (door: string) =>
  `M5 9.6l5.9-4.8a1.7 1.7 0 0 1 2.2 0L19 9.6v9.2a1.7 1.7 0 0 1-1.7 1.7${door}H6.7A1.7 1.7 0 0 1 5 18.8z`;
const HOUSE = BODY('H14v-3.8a2 2 0 0 0-4 0v3.8');
const BACK_TRIANGLE =
  'M15.5 6.3v11.4a1 1 0 0 1-1.6.8l-6-5.7a1 1 0 0 1 0-1.5l6-5.7a1 1 0 0 1 1.6.7z';
const WINDOW =
  'M14.3 12.5h1.4a.8.8 0 0 1 .8.8v1.4a.8.8 0 0 1-.8.8h-1.4a.8.8 0 0 1-.8-.8v-1.4a.8.8 0 0 1 .8-.8z';
const GEARS: Record<TvGearStyle, string> = {
  '1': roundGear(8, 8.5, 1.6, 2.4, 3),
  '2': roundGear(6, 8.4, 1.7, 2.2, 3.2),
  '3': roundGear(8, 8.5, 1.3, 0.9, 3),
  '4': roundGear(8, 8.6, 1.5, 1.6, 3),
};

/** O desenho que só tem miolo, sem traço (a lua do Modo Dormir, igual à do launcher). */
const SOLID: ReadonlySet<TvIconName> = new Set<TvIconName>(['sleep']);

/** O traço de cada ícone (vazio quando o desenho é só miolo). */
const PATHS: Record<TvIconName, string> = {
  'clock-animated':
    'M12 3.5v4.5 M12 7.5l2.5 2 M12 7.5l-1 3.5 M20.5 12a8.5 8.5 0 1 1-17 0 8.5 8.5 0 0 1 17 0z',
  // A volta da TV: a seta que faz a curva (a seta reta, `arrow-back`, é a do cabeçalho, de volta ao Início).
  back: 'M9 14L4.5 9.5 9 5 M4.5 9.5H14a5.5 5.5 0 0 1 0 11h-3',
  'arrow-back': 'M19 12H5 M11 6l-6 6 6 6',
  // A casa: telhado com cantos arredondados, corpo e a porta.
  // A casa do Início da TV: um contorno só (telhado, paredes e a porta de cantos redondos), sem traço solto.
  home: 'M4 10.5L12 4l8 6.5V19a1.5 1.5 0 0 1-1.5 1.5H15v-5a1.5 1.5 0 0 0-1.5-1.5h-3A1.5 1.5 0 0 0 9 15.5v5H5.5A1.5 1.5 0 0 1 4 19z',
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
  // O sinal de mais único do controle (fileira de atalhos, volume e canal): braços iguais e pontas redondas.
  plus: 'M12 6v12 M6 12h12',
  // Alça de arrastar (seis pontos, cheios: ver `FILLS`) e as setas de ordem, com haste e ponta arredondada.
  grip: '',
  'arrow-up': 'M12 19V6 M6.5 11.5L12 6l5.5 5.5',
  'arrow-down': 'M12 5v13 M6.5 12.5L12 18l5.5-5.5',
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
  // A engrenagem arredondada da tecla redonda (dentes suaves, mesmo traço do conjunto). O `settings` acima fica igual ao
  // do launcher; esta é só do controle.
  gear: 'M12 2.75L12.4 2.77L12.8 2.85L13.18 3.03L13.51 3.42L13.78 3.96L14.05 4.37L14.33 4.60L14.64 4.75L14.95 4.89L15.26 5.01L15.58 5.12L15.95 5.16L16.43 5.05L17 4.86L17.51 4.82L17.91 4.96L18.24 5.19L18.54 5.46L18.81 5.76L19.04 6.09L19.18 6.49L19.14 7.00L18.95 7.57L18.84 8.05L18.88 8.42L18.99 8.74L19.11 9.05L19.25 9.36L19.4 9.67L19.63 9.95L20.04 10.22L20.58 10.49L20.97 10.82L21.15 11.20L21.23 11.60L21.25 12.00L21.23 12.40L21.15 12.80L20.97 13.18L20.58 13.51L20.04 13.78L19.63 14.05L19.4 14.33L19.25 14.64L19.11 14.95L18.99 15.26L18.88 15.58L18.84 15.95L18.95 16.43L19.14 17.00L19.18 17.51L19.04 17.91L18.81 18.24L18.54 18.54L18.24 18.81L17.91 19.04L17.51 19.18L17 19.14L16.43 18.95L15.95 18.84L15.58 18.88L15.26 18.99L14.95 19.11L14.64 19.25L14.33 19.40L14.05 19.63L13.78 20.04L13.51 20.58L13.18 20.97L12.8 21.15L12.4 21.23L12 21.25L11.6 21.23L11.2 21.15L10.82 20.97L10.49 20.58L10.22 20.04L9.95 19.63L9.67 19.40L9.36 19.25L9.05 19.11L8.74 18.99L8.42 18.88L8.05 18.84L7.57 18.95L7 19.14L6.49 19.18L6.09 19.04L5.76 18.81L5.46 18.54L5.19 18.24L4.96 17.91L4.82 17.51L4.86 17.00L5.05 16.43L5.16 15.95L5.12 15.58L5.01 15.26L4.89 14.95L4.75 14.64L4.6 14.33L4.37 14.05L3.96 13.78L3.42 13.51L3.03 13.18L2.85 12.80L2.77 12.40L2.75 12.00L2.77 11.60L2.85 11.20L3.03 10.82L3.42 10.49L3.96 10.22L4.37 9.95L4.6 9.67L4.75 9.36L4.89 9.05L5.01 8.74L5.12 8.42L5.16 8.05L5.05 7.57L4.86 7.00L4.82 6.49L4.96 6.09L5.19 5.76L5.46 5.46L5.76 5.19L6.09 4.96L6.49 4.82L7 4.86L7.57 5.05L8.05 5.16L8.42 5.12L8.74 5.01L9.05 4.89L9.36 4.75L9.67 4.60L9.95 4.37L10.22 3.96L10.49 3.42L10.82 3.03L11.2 2.85L11.6 2.77z M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z',
  // A lua do Modo Dormir (cheia). O círculo Dormir do TV Livre na TV usa este mesmo desenho (`ic_sleep.xml`).
  sleep: 'M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z',
  // A mesma lua em contorno, no traço do conjunto: a opção Modo dormir da janela de desligar.
  moon: 'M19.5 14.2A7.8 7.8 0 0 1 9.8 4.5a7.8 7.8 0 1 0 9.7 9.7z',
  // O alto-falante com as ondas: o som ligado (o mudo é o mesmo corpo cortado).
  speaker: `${SPEAKER} M15.8 9.3a4 4 0 0 1 0 5.4 M18.7 6.6a8 8 0 0 1 0 10.8`,
  // Uma tela com o pé: serve aos estados em que a TV só é vista (sem controle) ou nem isso (sem acesso).
  tv: 'M6 4.5h12a3 3 0 0 1 3 3V14a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3V7.5a3 3 0 0 1 3-3z M8 20.5h8 M12 17v3.5',
  // As opções em estudo das teclas redondas (TV_KEY_ICONS escolhe; o padrão continua nos desenhos de cima).
  'home-a':
    'M2.5 11L12 3.5l9.5 7.5 M5 9.3V19a1.5 1.5 0 0 0 1.5 1.5h11A1.5 1.5 0 0 0 19 19V9.3 M10 20.5v-4a2 2 0 0 1 4 0v4',
  'home-a1': `${ROOF} ${WALLS} ${DOOR}`,
  'home-a2': `M2.5 11.3Q12 1.6 21.5 11.3 ${WALLS} ${DOOR}`,
  'home-a3': `${ROOF} ${WALLS} M8 20.5v-3.6a1.8 1.8 0 0 1 3.6 0v3.6 ${WINDOW}`,
  'home-a4': `M2.2 11.4l8.6-6.5a2 2 0 0 1 2.4 0l8.6 6.5 M4.5 10v8.6a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2V10 M10.2 20.6v-3.2a1.8 1.8 0 0 1 3.6 0v3.2`,
  'home-a5': `${ROOF} ${WALLS} ${DOOR} M15.6 7V5a1 1 0 0 1 1-1h.8a1 1 0 0 1 1 1v4`,
  'home-a6': `${ROOF} ${WALLS} M10.6 20.5v-2.4a1.4 1.4 0 0 1 2.8 0v2.4`,
  'back-1': 'M15 5l-7 7 7 7',
  'back-2': 'M19 12H5 M11 6l-6 6 6 6',
  'back-3': `${dot(12, 12, 9)} M13.3 8.5L9.8 12l3.5 3.5`,
  'back-4': 'M8.5 6L4 10.5 8.5 15 M4.5 10.5h10a5 5 0 0 1 0 10H11',
  'back-5': BACK_TRIANGLE,
  'gear-1': GEARS['1'],
  'gear-2': GEARS['2'],
  'gear-3': GEARS['3'],
  'gear-4': GEARS['4'],
};

/** O miolo cheio de cada ícone que o tem (pinta com a cor do traço e leva o mesmo traço por fora). */
const FILLS: Partial<Record<TvIconName, string>> = {
  'media-previous': 'M17.5 7.2v9.6L10 12z',
  'media-next': 'M6.5 7.2v9.6L14 12z',
  'media-play': 'M8 5.6v12.8L18.4 12z',
  'media-pause': `${bar(6.5)} ${bar(13.7)}`,
  grip: [8.5, 15.5].flatMap((x) => [6, 12, 18].map((y) => dot(x, y, 1.4))).join(' '),
  more: `${dot(12, 5.5, 1.25)} ${dot(12, 12, 1.25)} ${dot(12, 18.5, 1.25)}`,
  grid: [6, 12, 18].flatMap((y) => [6, 12, 18].map((x) => dot(x, y, 1.1))).join(' '),
};

/**
 * O miolo que se pinta enquanto a tecla está acesa (`fillWhenLit`): a casa inteira (a porta fica vazada, ela faz parte
 * do contorno), a engrenagem com o furo do meio (`evenodd`) e só o corpo do alto-falante (as ondas e o X são traços).
 */
const INNERS: Partial<Record<TvIconName, string>> = {
  home: PATHS.home,
  gear: PATHS.gear,
  speaker: SPEAKER,
  mute: SPEAKER,
  'home-a':
    'M5 9.1L12 4l7 5.1V19a1.5 1.5 0 0 1-1.5 1.5H14v-4a2 2 0 0 0-4 0v4H6.5A1.5 1.5 0 0 1 5 19z',
  'home-a1': HOUSE,
  'home-a2':
    'M5 9.8Q12 3.6 19 9.8V19a1.7 1.7 0 0 1-1.7 1.7H14v-3.8a2 2 0 0 0-4 0v3.8H6.7A1.7 1.7 0 0 1 5 19z',
  'home-a3': `${BODY('H11.6v-3.6a1.8 1.8 0 0 0-3.6 0v3.6')} ${WINDOW}`,
  'home-a4':
    'M4.5 10l6.3-4.8a2 2 0 0 1 2.4 0l6.3 4.8v8.6a2 2 0 0 1-2 2h-3.7v-3.2a1.8 1.8 0 0 0-3.6 0v3.2H6.5a2 2 0 0 1-2-2z',
  'home-a5': HOUSE,
  'home-a6': BODY('H13.4v-2.4a1.4 1.4 0 0 0-2.8 0v2.4'),
  'back-5': BACK_TRIANGLE,
  'gear-1': GEARS['1'],
  'gear-2': GEARS['2'],
  'gear-3': GEARS['3'],
  'gear-4': GEARS['4'],
};

/**
 * Onde o desenho começa e termina na altura (em unidades do quadro de 24, sem o traço): `crop` corta o vazio de cima e
 * de baixo, para quem alinha pelo desenho e não pelo quadro (as pontas das pílulas).
 */
const SPANS: Partial<Record<TvIconName, readonly [number, number]>> = {
  plus: [5, 19],
  minus: [12, 12],
  up: [8.5, 14.5],
  down: [9.5, 15.5],
};

@Component({
  selector: 'app-tv-icon',
  host: { '[class.filled]': 'filled()', '[style.margin-block]': 'cropMargin()' },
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
      @if (isAnimatedClock()) {
        <g class="clock-face">
          <circle cx="12" cy="12" r="8.5" />
        </g>
        <g class="clock-hands">
          <line class="hour-hand" x1="12" y1="12" x2="12" y2="6" />
          <line class="minute-hand" x1="12" y1="12" x2="12" y2="4.5" />
        </g>
      } @else if (solid()) {
        <path class="fill" fill="currentColor" [attr.d]="path()" />
      } @else {
        @if (inner(); as inner) {
          <path class="inner" fill="currentColor" stroke="none" [attr.d]="inner" />
        }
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
    /*
     * O miolo da tecla acesa: aparece rápido ao toque e esmaece no mesmo tempo que a luz da tecla (--press-fade-ms). A
     * força vem de --tv-icon-lit-fill (1 = cheio, a cor do traço).
     */
    .inner {
      fill-rule: evenodd;
      opacity: 0;
    }
    :host(:is(.lit, .filled)) .inner {
      opacity: var(--tv-icon-lit-fill, 1);
    }
    @media (prefers-reduced-motion: no-preference) {
      .inner {
        transition: opacity var(--press-fade-ms, 900ms) cubic-bezier(0.4, 0, 0.2, 1);
      }
      :host(.lit) .inner {
        transition-duration: 140ms;
      }
    }
    /*
     * Ícone que se mexe no lugar ao toque (classe wiggle; o fx vem de appPressFx): balança de um lado para o outro e
     * volta, sem andar. Vale sobre a animação comum da tecla.
     */
    @media (prefers-reduced-motion: no-preference) {
      :host(.fx.wiggle) {
        animation: tv-wiggle 460ms var(--ease-out);
      }
    }
    @keyframes tv-wiggle {
      20% {
        transform: rotate(-16deg);
      }
      45% {
        transform: rotate(11deg);
      }
      70% {
        transform: rotate(-5deg);
      }
    }
    .clock-face circle {
      fill: none;
      stroke: currentColor;
      stroke-width: 2;
    }
    .clock-hands line {
      stroke: currentColor;
      stroke-width: 2.5;
      stroke-linecap: round;
      transform-origin: 12px 12px;
      transform-box: fill-box;
    }
    .clock-hands .hour-hand {
      stroke-width: 3;
    }
    .clock-hands .minute-hand {
      stroke-width: 2;
    }
    @media (prefers-reduced-motion: no-preference) {
      :host(.fx) .hour-hand {
        animation: fx-clock-hour 520ms var(--ease-out);
      }
      :host(.fx) .minute-hand {
        animation: fx-clock-minute 520ms var(--ease-out);
      }
    }
    @keyframes fx-clock-hour {
      from {
        transform: rotate(0deg);
      }
      to {
        transform: rotate(30deg);
      }
    }
    @keyframes fx-clock-minute {
      from {
        transform: rotate(0deg);
      }
      to {
        transform: rotate(360deg);
      }
    }
  `,
})
export class TvIcon {
  readonly name = input.required<TvIconName>();
  /** Pinta o miolo do desenho enquanto a tecla está acesa (classe `lit`, vinda de `appPressFx`), onde ele tem miolo. */
  readonly fillWhenLit = input(false);
  /** Deixa o miolo pintado enquanto valer (o mudo ativo), além do tempo aceso. */
  readonly filled = input(false);
  /** Ocupa na altura só o desenho, não o quadro inteiro (onde o desenho tem a medida em `SPANS`). */
  readonly crop = input(false);

  /** A margem que corta o vazio: o ícone mede 1,5em, então cada unidade do quadro vale 1/16 em. */
  protected cropMargin(): string | null {
    const span = this.crop() ? SPANS[this.name()] : undefined;
    return span ? `${-span[0] / 16}em ${(span[1] - 24) / 16}em` : null;
  }

  protected inner(): string | null {
    return this.fillWhenLit() || this.filled() ? (INNERS[this.name()] ?? null) : null;
  }

  protected path(): string {
    return PATHS[this.name()];
  }

  protected fill(): string | null {
    return FILLS[this.name()] ?? null;
  }

  protected solid(): boolean {
    return SOLID.has(this.name());
  }

  protected isAnimatedClock(): boolean {
    return this.name() === 'clock-animated';
  }
}
