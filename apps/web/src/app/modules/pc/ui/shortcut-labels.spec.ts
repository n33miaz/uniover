import { SHORTCUTS } from '../data/pc-shortcuts';
import { shortcutLabel } from './shortcut-labels';

describe('shortcutLabel', () => {
  it('gives each shortcut a label that no other one has', () => {
    const labels = SHORTCUTS.map((shortcut) => shortcutLabel(shortcut.id));
    expect(labels.filter((label, index) => labels.indexOf(label) !== index)).toEqual([]);
  });

  it.each([
    ['undo', 'Desfazer', 'redo', 'Refazer'],
    ['snap-left', 'Encaixar à Esquerda', 'snap-right', 'Encaixar à Direita'],
    ['maximize', 'Maximizar', 'minimize', 'Minimizar'],
    ['new-tab', 'Nova Aba', 'close-tab', 'Fechar Aba'],
    ['previous-tab', 'Aba Anterior', 'next-tab', 'Aba Seguinte'],
    ['back', 'Voltar', 'forward', 'Avançar'],
    ['zoom-out', 'Reduzir', 'zoom-in', 'Ampliar'],
    ['video-back-5', 'Voltar 5 s', 'video-forward-5', 'Avançar 5 s'],
    ['video-back-10', 'Voltar 10 s', 'video-forward-10', 'Avançar 10 s'],
    ['video-volume-down', 'Volume − do Player', 'video-volume-up', 'Volume + do Player'],
    ['slides-previous', 'Slide Anterior', 'slides-next', 'Próximo Slide'],
    ['slides-black', 'Tela Preta', 'slides-white', 'Tela Branca'],
  ])('does not swap %s (%s) with %s (%s)', (one, oneLabel, other, otherLabel) => {
    expect(shortcutLabel(one)).toBe(oneLabel);
    expect(shortcutLabel(other)).toBe(otherLabel);
  });

  it('falls back to the id of a shortcut that has no label', () => {
    expect(shortcutLabel('not-in-the-catalog')).toBe('not-in-the-catalog');
  });
});
