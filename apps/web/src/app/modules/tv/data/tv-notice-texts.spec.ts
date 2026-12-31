import { NOTICE_LABEL_IDS, noticeLabel, toastLabel } from './tv-notice-texts';
import { unsupportedKeyMessage } from './tv-store';

/** With an icon and one button, this is what fits in one line on a 320 px screen. */
const MAX_LETTERS = 22;

describe('TV notice texts', () => {
  it('has at most 15 labels, all different', () => {
    const labels = NOTICE_LABEL_IDS.map(noticeLabel);
    expect(new Set(labels).size).toBe(labels.length);
    expect(labels.length).toBeLessThanOrEqual(15);
  });

  it.each(NOTICE_LABEL_IDS)('keeps "%s" short, without a full stop', (id) => {
    expect(noticeLabel(id).length).toBeLessThanOrEqual(MAX_LETTERS);
    expect(noticeLabel(id)).not.toMatch(/[.…]/);
  });

  it('uses the approved words', () => {
    expect(noticeLabel('accept')).toBe('Aceite na TV');
    expect(noticeLabel('failed')).toBe('Falha ao Conectar');
    expect(noticeLabel('starting')).toBe('Ligando');
    expect(noticeLabel('offline')).toBe('Sem Conexão');
    expect(noticeLabel('accepted')).toBe('TV liberada');
    expect(noticeLabel('accept-refused')).toBe('TV recusou');
    expect(noticeLabel('accept-timeout')).toBe('Sem resposta');
  });

  it('sends every key the TV lacks to its own remote, and any other failure to a new tap', () => {
    for (const key of ['MUTE', 'CHANNEL_UP', 'HOME'] as const) {
      expect(toastLabel(unsupportedKeyMessage(key))).toBe('remote');
    }
    expect(toastLabel('Algumas teclas foram ignoradas.')).toBe('again');
  });
});
