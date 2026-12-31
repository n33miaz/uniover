import { REMOTES, remoteById, type RemoteId } from '../data/pc-remotes';
import { remoteButtonLabel, remoteName } from './remote-labels';

const labelsOf = (id: RemoteId): string[] => {
  const { transport, buttons } = remoteById(id)!;
  return [
    ...(transport ? [transport.previous, transport.toggle, transport.next] : []),
    ...buttons,
  ].map((button) => remoteButtonLabel(button.id));
};

describe('remoteButtonLabel', () => {
  it.each(REMOTES.map((remote) => remote.id))(
    'gives each button of %s a label of its own',
    (id) => {
      const labels = labelsOf(id);
      expect(new Set(labels).size).toBe(labels.length);
    },
  );

  it.each([
    ['back', 'Voltar', 'forward', 'Avançar'],
    ['previous-tab', 'Aba Anterior', 'next-tab', 'Aba Seguinte'],
    ['zoom-out', 'Zoom −', 'zoom-in', 'Zoom +'],
    ['back-10', 'Voltar 10 segundos', 'forward-10', 'Avançar 10 segundos'],
    ['previous', 'Faixa anterior', 'next', 'Próxima faixa'],
    ['volume-down', 'Volume −', 'volume-up', 'Volume +'],
    ['slower', 'Mais Lento', 'faster', 'Mais Rápido'],
    ['previous-video', 'Vídeo Anterior', 'next-video', 'Próximo Vídeo'],
    ['fullscreen', 'Tela Cheia', 'exit-fullscreen', 'Sair da Tela Cheia'],
  ])('does not swap %s (%s) with %s (%s)', (one, oneLabel, other, otherLabel) => {
    expect(remoteButtonLabel(one)).toBe(oneLabel);
    expect(remoteButtonLabel(other)).toBe(otherLabel);
  });

  it('names the two command keys of the number pad', () => {
    expect(remoteButtonLabel('backspace')).toBe('Apagar');
    expect(remoteButtonLabel('enter')).toBe('Enter');
  });

  it('keeps an unknown button id as its label and names a configured remote', () => {
    expect(remoteButtonLabel('unknown-button')).toBe('unknown-button');
    expect(remoteName('youtube')).toBe('YouTube');
  });
});
