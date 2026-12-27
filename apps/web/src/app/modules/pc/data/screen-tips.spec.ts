import { screenTips } from './screen-tips';

const icons = (...args: Parameters<typeof screenTips>) =>
  screenTips(...args).map(({ icon }) => icon);

describe('screenTips', () => {
  it('without touch, teaches only the buttons on show, in touchpad mode too', () => {
    expect(icons('pad', false)).toEqual(['keyboard', 'full']);
    expect(icons('pad', false, false)).toEqual(['keyboard']);
  });

  it('teaches every touchpad gesture on the mouse surface, and none about the image', () => {
    expect(icons('pad', true, false)).toEqual([
      'move',
      'tap',
      'two-tap',
      'scroll',
      'drag',
      'keyboard',
    ]);
  });

  it.each([
    ['direct', 'Segurar parado', 'Botão direito'],
    ['direct', 'Tocar, tocar de novo e arrastar', 'Arrastar janelas e arquivos'],
    ['direct', 'Dois dedos andando', 'Rolar a página no PC'],
    ['pad', 'Arrastar um dedo', 'Mover o ponteiro'],
    ['pad', 'Segurar e mover', 'Arrastar janelas e arquivos'],
    ['pad', 'Dois dedos andando', 'Rolar a página no PC'],
  ] as const)('in %s, "%s" is "%s"', (mode, gesture, result) => {
    expect(screenTips(mode, true).find((tip) => tip.gesture === gesture)?.result).toBe(result);
  });

  it('does not teach a gesture of one mode in the other', () => {
    const gestures = (mode: 'direct' | 'pad') => screenTips(mode, true).map((tip) => tip.gesture);
    expect(gestures('direct')).not.toContain('Arrastar um dedo');
    expect(gestures('direct')).not.toContain('Segurar e mover');
    expect(gestures('pad')).not.toContain('Segurar parado');
    expect(gestures('pad')).not.toContain('Abrir ou fechar dois dedos');
  });
});
