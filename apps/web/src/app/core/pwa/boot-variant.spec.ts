import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { bootVariantFor, openingVariantFor } from './boot-variant';

describe('bootVariantFor', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => localStorage.clear());

  it.each([
    ['/', 'home'],
    ['/index.html', 'home'],
    ['', 'home'],
    ['/tv', 'tv'],
    ['/tv/', 'tv'],
    ['/tv/apps', 'tv'],
    ['/tv?painel=apps#x', 'tv'],
    ['/tv/#painel', 'tv'],
    ['/pc', 'pc'],
    ['/pc/mouse', 'pc'],
    ['/pc/teclado', 'pc'],
    ['/pc/tela', 'pc'],
    ['/pc/', 'pc'],
    ['/pc/ajustes', 'pc-page'],
    ['/pc/ajustes/', 'pc-page'],
    ['/videos', 'videos'],
    ['/videos/1', 'videos'],
    ['/compras', 'shopping'],
    ['/compras/carrinho', 'shopping'],
    ['/treino/sessao/exercicio', 'training-session-exercise'],
    ['/treino/sessao', 'training-session'],
    ['/treino/glossario', 'training-glossary'],
    ['/treino/exercicios/agachamento/editar', 'training-exercise-form'],
    ['/treino/exercicios/novo', 'training-exercise-form'],
    ['/treino/exercicios/mapa', 'training-map'],
    ['/treino/exercicios/agachamento', 'training-exercise-detail'],
    ['/treino/exercicios', 'training-library'],
    ['/treino/rotinas', 'training-routines'],
    ['/treino/rotinas/forca', 'training-routine-editor'],
    ['/treino/progresso', 'training-progress'],
    ['/treino/alimentacao', 'training-food'],
    ['/treino/corpo/avaliacoes/importar', 'training-assessment-import'],
    ['/treino/corpo/avaliacoes/nova', 'training-assessment-editor'],
    ['/treino/corpo/avaliacoes/imc/editar', 'training-assessment-editor'],
    ['/treino/corpo/avaliacoes/imc', 'training-assessment-detail'],
    ['/treino/corpo/avaliacoes', 'training-assessments'],
    ['/treino/corpo', 'training-body'],
    ['/treino', 'training-today'],
    ['/ajustes', 'settings'],
    ['/ajustes/perfil', 'settings-profile'],
    ['/ajustes/aparencia', 'settings-appearance'],
    ['/ajustes/seguranca', 'settings-security'],
    ['/ajustes/seguranca/siri', 'settings-siri'],
    ['/ajustes/pessoas', 'settings-people'],
    ['/ajustes/tvs-por-pessoa', 'settings-tv-people'],
    ['/ajustes/tv/sala/historico', 'settings-tv-history'],
    ['/ajustes/auditoria', 'settings-audit'],
    ['/ajustes/sistema', 'settings-system'],
    ['/ajustes/dispositivos', 'settings-devices'],
    ['/ajustes/aparelhos', 'settings-devices'],
    ['/ajustes/sobre/creditos', 'settings-credits'],
    ['/ajustes/creditos', 'settings-credits'],
    ['/ajustes/sobre', 'settings-about'],
    ['/ajustes/tours', 'settings-about'],
    ['/entrar/qr', 'auth-qr'],
    ['/entrar', 'auth-login'],
    ['/recuperar-senha', 'auth-recovery'],
    ['/redefinir-senha', 'auth-reset'],
    ['/convite', 'auth-invite'],
    ['/boas-vindas', 'auth-welcome'],
    ['/conectar', 'devices-connect'],
    ['/conhecer', 'devices-connect'],
    ['/instalar', 'devices-connect'],
    ['/qualquer-coisa', 'home'],
  ])('maps %s to %s', (path, expected) => {
    expect(bootVariantFor(path)).toBe(expected);
  });

  it('keeps case sensitive paths and falls back to home', () => {
    expect(bootVariantFor('/TV')).toBe('home');
    expect(bootVariantFor('/TV/')).toBe('home');
    expect(bootVariantFor('/AJUSTES')).toBe('home');
  });

  it('treats repeated slashes as an unknown route', () => {
    expect(bootVariantFor('//tv')).toBe('home');
    expect(bootVariantFor('/tv//')).toBe('tv');
    expect(bootVariantFor('//')).toBe('home');
  });
});

describe('openingVariantFor', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => localStorage.clear());

  it('returns the variant itself off the root, whatever the account hint', () => {
    expect(openingVariantFor('/tv')).toBe('tv');
    expect(openingVariantFor('/pc')).toBe('pc');
    expect(openingVariantFor('/treino')).toBe('training-today');
  });

  it('shows the presentation on the root when there is no account hint', () => {
    expect(openingVariantFor('/')).toBe('devices-connect');
    // Somente a raiz exata aciona a dica da conta; '/index.html' já traz o desenho da Início.
    expect(openingVariantFor('/index.html')).toBe('home');
  });

  it('shows the home variant on the root when an account hint exists', () => {
    localStorage.setItem('uniover.account-id', 'conta-1');
    expect(openingVariantFor('/')).toBe('home');
    expect(openingVariantFor('/index.html')).toBe('home');
  });

  it('keeps the variant when localStorage is blocked on the root', () => {
    const originalDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    Object.defineProperty(globalThis, 'localStorage', {
      get: () => {
        throw new Error('storage blocked');
      },
      configurable: true,
    });
    try {
      expect(openingVariantFor('/')).toBe('home');
      expect(openingVariantFor('/tv')).toBe('tv');
    } finally {
      if (originalDescriptor) {
        Object.defineProperty(globalThis, 'localStorage', originalDescriptor);
      }
    }
  });
});
