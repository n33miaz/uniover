import { cleanupKindText, cleanupOutcomeText, cleanupReasonText } from './tv-cleanup-text';

describe('tv cleanup text', () => {
  it('says "TV em uso" for every reason that means someone may be watching', () => {
    for (const reason of ['media-in-use', 'app-in-use', 'recent-command']) {
      expect(cleanupReasonText(reason)).toBe('TV em uso');
    }
  });

  it('maps every explicit reason alias to its display text', () => {
    expect(cleanupReasonText('app-in-use')).toBe('TV em uso');
    expect(cleanupReasonText('recent-command')).toBe('TV em uso');
    expect(cleanupReasonText('state-unavailable')).toBe('a TV não respondeu');
    expect(cleanupReasonText('app-closing-disabled')).toBe(
      'fechar apps em segundo plano está desligado',
    );
    expect(cleanupReasonText('model-unconfirmed')).toBe('modelo não confirmado');
    expect(cleanupReasonText('memory-unavailable')).toBe('a TV não respondeu');
    expect(cleanupReasonText('automatic-only')).toBe('a Samsung faz a manutenção sozinha');
    expect(cleanupReasonText('permission-required')).toBe('falta permitir o UniOver na TV');
    expect(cleanupReasonText('foreground-unverifiable')).toBe('sem certeza do app em uso');
    expect(cleanupReasonText('cleanup_in_progress')).toBe('outra limpeza em andamento');
  });

  it('uses the fallback text for missing and unknown reasons', () => {
    const fallback = 'a TV não pôde ser limpa agora';
    expect(cleanupReasonText(null)).toBe(fallback);
    expect(cleanupReasonText(undefined)).toBe(fallback);
    expect(cleanupReasonText('algo-novo')).toBe(fallback);
  });

  it('names the kinds', () => {
    expect([cleanupKindText('light'), cleanupKindText('deep'), cleanupKindText('manual')]).toEqual([
      'Leve',
      'Profunda',
      'Manual',
    ]);
  });

  it('describes what a finished cleanup did without promising a number it did not measure', () => {
    const base = {
      result: 'completed',
      reason: null,
      closedApps: 0,
      memoryBeforeMb: null,
      memoryAfterMb: null,
    };
    expect(cleanupOutcomeText(base)).toBe('Nada para fechar');
    expect(cleanupOutcomeText({ ...base, closedApps: 2 })).toBe('Fechou 2 apps');
    expect(cleanupOutcomeText({ ...base, closedApps: 1 })).toBe('Fechou 1 app');
    expect(cleanupOutcomeText({ ...base, memoryBeforeMb: 200, memoryAfterMb: 300 })).toBe(
      'Liberou 100 MB',
    );
    expect(
      cleanupOutcomeText({ ...base, closedApps: 3, memoryBeforeMb: 200, memoryAfterMb: 300 }),
    ).toBe('Fechou 3 apps e liberou 100 MB');
    expect(cleanupOutcomeText({ ...base, result: 'skipped', reason: 'media-in-use' })).toBe(
      'Pulada: TV em uso',
    );
    expect(cleanupOutcomeText({ ...base, result: 'skipped', reason: null })).toBe(
      'Pulada: a TV não pôde ser limpa agora',
    );
  });

  it('omits memory changes below 20 MB and includes changes at 20 MB', () => {
    const base = {
      result: 'completed',
      reason: null,
      closedApps: 0,
      memoryBeforeMb: 100,
      memoryAfterMb: 119,
    };
    expect(cleanupOutcomeText(base)).toBe('Nada para fechar');
    expect(cleanupOutcomeText({ ...base, closedApps: 1 })).toBe('Fechou 1 app');
    expect(cleanupOutcomeText({ ...base, memoryAfterMb: 120 })).toBe('Liberou 20 MB');
    expect(cleanupOutcomeText({ ...base, closedApps: 1, memoryAfterMb: 120 })).toBe(
      'Fechou 1 app e liberou 20 MB',
    );
  });

  it('omits negative and partially unavailable memory changes', () => {
    const base = {
      result: 'completed',
      reason: null,
      closedApps: 0,
      memoryBeforeMb: 120,
      memoryAfterMb: 100,
    };
    expect(cleanupOutcomeText(base)).toBe('Nada para fechar');
    expect(cleanupOutcomeText({ ...base, closedApps: 1 })).toBe('Fechou 1 app');
    expect(cleanupOutcomeText({ ...base, memoryBeforeMb: null })).toBe('Nada para fechar');
    expect(cleanupOutcomeText({ ...base, memoryAfterMb: null })).toBe('Nada para fechar');
  });
});
