import { InjectionToken } from '@angular/core';

/** The two ways the finger drives the PC on the screen (direct touch and touchpad). */
export type ScreenTipsMode = 'direct' | 'pad';

/** The drawing next to each tip (one SVG path set per gesture, see `ScreenTipsSheet`). */
export type ScreenTipIcon =
  | 'tap'
  | 'double'
  | 'two-tap'
  | 'hold'
  | 'drag'
  | 'pinch'
  | 'zoom-reset'
  | 'scroll'
  | 'move'
  | 'pan'
  | 'keyboard'
  | 'full';

/** One line of the gestures sheet: what the finger does and what happens on the PC. */
export interface ScreenTip {
  readonly icon: ScreenTipIcon;
  readonly gesture: string;
  readonly result: string;
}

export interface ScreenTipsConfig {
  /** Shows the "Gestos" button on the PC screen. */
  readonly enabled: boolean;
  /** Marks the button with a dot until this account opens the sheet once on this device. */
  readonly markUntilOpened: boolean;
}

export const DEFAULT_SCREEN_TIPS: ScreenTipsConfig = { enabled: true, markUntilOpened: true };

export const SCREEN_TIPS_CONFIG = new InjectionToken<ScreenTipsConfig>('SCREEN_TIPS_CONFIG', {
  factory: () => DEFAULT_SCREEN_TIPS,
});

/** Per account: one account opening the sheet does not hide the dot for another one on the same phone. */
export function screenTipsSeenKey(accountId: string): string {
  return `uniover.pc.screen.tips.seen.${encodeURIComponent(accountId)}`;
}

const KEYBOARD_TIP: ScreenTip = {
  icon: 'keyboard',
  gesture: $localize`:@@pc.screen.tips.keyboard:Teclado`,
  result: $localize`:@@pc.screen.tips.keyboard.result:Digite no PC`,
};
const FULL_TIP: ScreenTip = {
  icon: 'full',
  gesture: $localize`:@@pc.screen.tips.full:Tela cheia`,
  result: $localize`:@@pc.screen.tips.full.result:Imagem maior, com o celular deitado`,
};

/** In direct touch the empty part around the image belongs to the image (see `ScreenTouch`). */
const EMPTY_TIP: ScreenTip = {
  icon: 'pan',
  gesture: $localize`:@@pc.screen.tips.empty:Começar na parte preta`,
  result: $localize`:@@pc.screen.tips.empty.result:Mover a imagem com um dedo, zoom com dois`,
};

/** With the touchpad on the empty part is touchpad too: what moves the image is direct touch. */
const PAD_EMPTY_TIP: ScreenTip = {
  icon: 'move',
  gesture: $localize`:@@pc.screen.tips.empty:Começar na parte preta`,
  result: $localize`:@@pc.screen.tips.pad.empty.result:Também é touchpad. Para mover a imagem, desligue-o`,
};

/** Direct touch: the finger is the mouse where it touches (gestures read by `ScreenTouch`). */
const DIRECT_TIPS: readonly ScreenTip[] = [
  {
    icon: 'tap',
    gesture: $localize`:@@pc.screen.tips.tap:Um toque`,
    result: $localize`:@@pc.screen.tips.tap.result:Clique`,
  },
  {
    icon: 'double',
    gesture: $localize`:@@pc.screen.tips.double:Dois toques`,
    result: $localize`:@@pc.screen.tips.double.result:Clique duplo`,
  },
  {
    icon: 'two-tap',
    gesture: $localize`:@@pc.screen.tips.pad.two:Toque com dois dedos`,
    result: $localize`:@@pc.screen.tips.hold.result:Botão direito`,
  },
  {
    icon: 'hold',
    gesture: $localize`:@@pc.screen.tips.hold:Segurar parado`,
    result: $localize`:@@pc.screen.tips.hold.result:Botão direito`,
  },
  {
    icon: 'drag',
    gesture: $localize`:@@pc.screen.tips.drag:Tocar, tocar de novo e arrastar`,
    result: $localize`:@@pc.screen.tips.drag.result:Arrastar janelas e arquivos`,
  },
  {
    icon: 'scroll',
    gesture: $localize`:@@pc.screen.tips.pad.scroll:Dois dedos andando`,
    result: $localize`:@@pc.screen.tips.scroll.result:Rolar a página no PC`,
  },
  {
    icon: 'pinch',
    gesture: $localize`:@@pc.screen.tips.pinch:Abrir ou fechar dois dedos`,
    result: $localize`:@@pc.screen.tips.pinch.result:Zoom na imagem`,
  },
  {
    icon: 'zoom-reset',
    gesture: $localize`:@@pc.screen.tips.zoom.reset:Dois toques com zoom`,
    result: $localize`:@@pc.screen.tips.zoom.reset.result:Imagem no tamanho normal`,
  },
  EMPTY_TIP,
  KEYBOARD_TIP,
  FULL_TIP,
];

/** "Touchpad": the screen works like a laptop touchpad (gestures read by `PadGesture`). */
const PAD_TIPS: readonly ScreenTip[] = [
  {
    icon: 'move',
    gesture: $localize`:@@pc.screen.tips.pad.move:Arrastar um dedo`,
    result: $localize`:@@pc.screen.tips.pad.move.result:Mover o ponteiro`,
  },
  {
    icon: 'tap',
    gesture: $localize`:@@pc.screen.tips.tap:Um toque`,
    result: $localize`:@@pc.screen.tips.tap.result:Clique`,
  },
  {
    icon: 'two-tap',
    gesture: $localize`:@@pc.screen.tips.pad.two:Toque com dois dedos`,
    result: $localize`:@@pc.screen.tips.hold.result:Botão direito`,
  },
  {
    icon: 'scroll',
    gesture: $localize`:@@pc.screen.tips.pad.scroll:Dois dedos andando`,
    result: $localize`:@@pc.screen.tips.scroll.result:Rolar a página no PC`,
  },
  {
    icon: 'drag',
    gesture: $localize`:@@pc.screen.tips.pad.hold:Segurar e mover`,
    result: $localize`:@@pc.screen.tips.drag.result:Arrastar janelas e arquivos`,
  },
  PAD_EMPTY_TIP,
  KEYBOARD_TIP,
  FULL_TIP,
];

/** The tips for the touch mode in use; without touch on the PC only the buttons apply. */
export function screenTips(
  mode: ScreenTipsMode,
  touch: boolean,
  fullscreen = true,
): readonly ScreenTip[] {
  const tips = !touch ? [KEYBOARD_TIP, FULL_TIP] : mode === 'pad' ? PAD_TIPS : DIRECT_TIPS;
  // The image and the full screen exist only on the PC screen: the mouse surface must not advertise them.
  return fullscreen ? tips : tips.filter((tip) => tip !== FULL_TIP && tip !== PAD_EMPTY_TIP);
}
