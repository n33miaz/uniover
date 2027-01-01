import type { AdbSheetPhase } from './tv-adb-permission';
import { agentOutdatedMessage } from './tv-errors';
import { adbDetail, noticeLabel } from './tv-notice-texts';

/**
 * How a request for the permission ended, in the one line of the TV screen. With "Pedir" or "Tentar" and "Agora não" beside
 * it at 320 px there is room for some 17 letters.
 */
export function adbEndLabel(phase: AdbSheetPhase): string {
  switch (phase) {
    case 'noanswer':
      return $localize`:@@tv.adb.end.noanswer.label:Sem Resposta`;
    case 'unreachable':
      return noticeLabel('silent');
    case 'failed':
      return noticeLabel('failed');
    case 'outdated':
      return $localize`:@@tv.access.begin.unsupported.title:Atualize o PC`;
    case 'expired':
      return $localize`:@@tv.adb.end.expired.label:Ninguém Aceitou`;
    default:
      return noticeLabel('accept');
  }
}

/** The whole sentence of each end, with the next step. */
export function adbEndDetail(phase: AdbSheetPhase): string {
  switch (phase) {
    case 'noanswer':
      return $localize`:@@tv.adb.end.noanswer:O pedido ficou sem resposta. Tente de novo.`;
    case 'unreachable':
      return $localize`:@@tv.adb.end.unreachable:A TV está desligada ou em outra rede. Ligue a TV e tente de novo.`;
    case 'outdated':
      return agentOutdatedMessage();
    case 'noprompt':
      return $localize`:@@tv.adb.end.noprompt:A TV não mostrou o pedido. Nela, abra Configurações > Sistema > Opções do desenvolvedor, ligue a Depuração USB e tente de novo.`;
    case 'refused':
      return $localize`:@@tv.adb.end.refused:A TV recusou o UniOver. Nela, abra Configurações > Sistema > Opções do desenvolvedor, toque em Revogar autorizações de depuração USB e tente de novo.`;
    default:
      return adbDetail(phase);
  }
}
