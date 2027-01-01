import type { AdbSheetPhase } from './tv-adb-permission';
import { adbEndDetail, adbEndLabel } from './tv-adb-permission-texts';
import { adbDetail } from './tv-notice-texts';

describe('adb permission texts', () => {
  it.each<[AdbSheetPhase, string]>([
    ['noanswer', 'Sem Resposta'],
    ['unreachable', 'TV sem Resposta'],
    ['failed', 'Falha ao Conectar'],
    ['outdated', 'Atualize o PC'],
    ['expired', 'Ninguém Aceitou'],
    ['intro', 'Aceite na TV'],
    ['asking', 'Aceite na TV'],
    ['noprompt', 'Aceite na TV'],
    ['refused', 'Aceite na TV'],
    ['notfound', 'Aceite na TV'],
    ['confirmsame', 'Aceite na TV'],
  ])('labels the "%s" phase as "%s"', (phase, label) => {
    expect(adbEndLabel(phase)).toBe(label);
  });

  it.each<[AdbSheetPhase, string]>([
    ['noanswer', 'O pedido ficou sem resposta. Tente de novo.'],
    ['unreachable', 'A TV está desligada ou em outra rede. Ligue a TV e tente de novo.'],
    ['outdated', 'Este computador precisa de uma atualização para fazer isso.'],
    [
      'noprompt',
      'A TV não mostrou o pedido. Nela, abra Configurações > Sistema > Opções do desenvolvedor, ligue a Depuração USB e tente de novo.',
    ],
    [
      'refused',
      'A TV recusou o UniOver. Nela, abra Configurações > Sistema > Opções do desenvolvedor, toque em Revogar autorizações de depuração USB e tente de novo.',
    ],
  ])('gives the "%s" end its own sentence with the next step', (phase, detail) => {
    expect(adbEndDetail(phase)).toBe(detail);
  });

  it.each<AdbSheetPhase>(['intro', 'asking', 'expired', 'failed', 'notfound', 'confirmsame'])(
    'shares the notice sentence for the "%s" phase',
    (phase) => {
      expect(adbEndDetail(phase)).toBe(adbDetail(phase));
    },
  );

  it('falls back to the accept label and the introduction for an unknown phase', () => {
    const unknown = 'unknown' as AdbSheetPhase;

    expect(adbEndLabel(unknown)).toBe('Aceite na TV');
    expect(adbEndDetail(unknown)).toBe('A TV precisa liberar o UniOver.');
  });
});
