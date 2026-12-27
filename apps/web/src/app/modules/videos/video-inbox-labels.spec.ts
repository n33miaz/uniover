import { describe, expect, it } from 'vitest';
import {
  activeFiltersLabel,
  capturedDateLabel,
  clipsAriaLabel,
  copyAriaLabel,
  decisionAriaLabel,
  itemsCountLabel,
  moreAriaLabel,
  noLinkMessage,
  savedMessage,
  useAriaLabel,
} from './video-inbox-labels';

const LINK = 'https://www.instagram.com/reel/abc/';

describe('video inbox labels', () => {
  it('tells a link that was discarded before apart from a saved one', () => {
    expect(savedMessage({ triage: 'trash' })).toContain('já foi descartado antes');
    for (const item of [{}, { triage: 'pending' as const }, { triage: 'keep' as const }]) {
      expect(savedMessage(item)).toBe('Link salvo com sucesso!');
    }
  });

  it('says when the text has no valid link', () => {
    expect(noLinkMessage()).toBe('Nenhum link válido encontrado no texto informado.');
  });

  it('puts the number in the counters', () => {
    expect(itemsCountLabel(3)).toBe('3 itens na caixa');
    expect(activeFiltersLabel(2)).toBe('Em uso: 2');
  });

  it('names the link in every control label', () => {
    expect(moreAriaLabel(LINK)).toBe(`Mais opções de ${LINK}`);
    expect(decisionAriaLabel(LINK)).toBe(`Decisão do item ${LINK}`);
    expect(useAriaLabel('Vídeo', LINK)).toBe(`Vídeo de ${LINK}`);
    expect(clipsAriaLabel(LINK)).toBe(`Trechos em segundos de ${LINK}`);
    expect(copyAriaLabel(LINK)).toBe(`Copiar link de ${LINK}`);
  });

  it('writes the capture date and time in the given locale', () => {
    // No offset: read as local time, so the result does not depend on the time zone.
    expect(capturedDateLabel('2026-03-05T14:07:00', 'pt-BR')).toBe('05/03/2026 14:07');
  });

  it('returns the original text when the locale is not valid', () => {
    expect(capturedDateLabel('2026-03-05T14:07:00', 'not_a_locale')).toBe('2026-03-05T14:07:00');
  });
});
