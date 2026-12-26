import { pcDotPhase, pcStatusHint, pcStatusLabel } from './pc-status';

describe('PC status', () => {
  it.each([
    ['ready', 'connected'],
    ['loading', 'connecting'],
    ['offline', 'pc-off'],
    ['unavailable', 'agent-off'],
  ] as const)('draws %s with the dot %s', (phase, dot) => {
    expect(pcDotPhase(phase)).toBe(dot);
  });

  it('says in the word that the commands go straight to the PC', () => {
    expect(pcStatusLabel('ready', 'direct')).toBe('Conectado, direto');
    expect(pcStatusLabel('ready', 'cloud')).toBe('Conectado');
  });

  it.each([
    ['loading', 'Conectando'],
    ['offline', 'Sem Conexão'],
    ['unavailable', 'Sem PC'],
  ] as const)('names %s the same by either path, and tells no path', (phase, label) => {
    for (const path of ['direct', 'cloud'] as const) {
      expect(pcStatusLabel(phase, path)).toBe(label);
      expect(pcStatusHint(phase, path)).toBeNull();
    }
  });

  it('tells the path of the commands only while connected', () => {
    expect(pcStatusHint('ready', 'direct')).toBe('Conexão direta com o PC');
    expect(pcStatusHint('ready', 'cloud')).toBe('Pela nuvem');
  });
});
