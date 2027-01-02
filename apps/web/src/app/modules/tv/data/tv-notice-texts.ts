import type { AdbSheetPhase } from './tv-adb-permission';
import { powerSilentText } from './tv-power';
import { unsupportedKeyMessage } from './tv-store';
import type { TvWakeHint } from './tv-types';

/** Every text of the notice line of the TV screen: the label, its button and what a screen reader hears after it. */
export const NOTICE_LABEL_IDS = [
  'accept',
  'accepted',
  'accept-refused',
  'accept-timeout',
  'failed',
  'silent',
  'offline',
  'starting',
  'other-tv',
  'pair',
  'owner',
  'again',
  'remote',
  'adjust',
  'session',
] as const;
export type NoticeLabelId = (typeof NOTICE_LABEL_IDS)[number];

/** One line at 320 px: shorten the text instead of letting it wrap. */
export function noticeLabel(id: NoticeLabelId): string {
  switch (id) {
    case 'accept':
      return $localize`:@@tv.notice.accept:Aceite na TV`;
    case 'accepted':
      return $localize`:@@tv.notice.accepted:TV liberada`;
    case 'accept-refused':
      return $localize`:@@tv.notice.accept.refused:TV recusou`;
    case 'accept-timeout':
      return $localize`:@@tv.notice.accept.timeout:Sem resposta`;
    case 'failed':
      return $localize`:@@tv.notice.failed:Falha ao Conectar`;
    case 'silent':
      return $localize`:@@tv.notice.silent:TV sem Resposta`;
    case 'offline':
      return $localize`:@@tv.notice.offline:Sem Conexão`;
    case 'starting':
      return $localize`:@@tv.notice.starting:Ligando`;
    case 'other-tv':
      return $localize`:@@tv.notice.other-tv:Outra TV Ligada`;
    case 'pair':
      return $localize`:@@tv.notice.pair:Pareie a TV`;
    case 'owner':
      return $localize`:@@tv.notice.owner:Fale com o Dono`;
    case 'again':
      return $localize`:@@tv.notice.again:Toque de Novo`;
    case 'remote':
      return $localize`:@@tv.notice.remote:Use o Controle da TV`;
    case 'adjust':
      return $localize`:@@tv.notice.adjust:Ajuste a TV`;
    case 'session':
      return $localize`:@@tv.notice.session:Sessão a Confirmar`;
  }
}

export type NoticeButtonId = 'ask' | 'retry' | 'use' | 'pair' | 'show' | 'type' | 'turn-on';

export function noticeButton(id: NoticeButtonId): string {
  switch (id) {
    case 'ask':
      return $localize`:@@tv.notice.button.ask:Pedir`;
    case 'retry':
      return $localize`:@@tv.notice.button.retry:Tentar`;
    case 'use':
      return $localize`:@@tv.notice.button.use:Usar`;
    case 'pair':
      return $localize`:@@tv.notice.button.pair:Parear`;
    case 'turn-on':
      return $localize`:@@tv.notice.button.turn-on:Ligar`;
    case 'type':
      return $localize`:@@tv.notice.button.type:Digitar`;
    case 'show':
      return $localize`:@@tv.notice.button.show:Ver`;
  }
}

/** The label of a failure the store tells: a key the TV lacks, or a TV that did not turn on or off, is for its own remote, the rest is worth a new tap. */
export function toastLabel(text: string): NoticeLabelId {
  const missingKey = (['MUTE', 'CHANNEL_UP', 'HOME'] as const).some(
    (key) => unsupportedKeyMessage(key) === text,
  );
  return missingKey || text === powerSilentText() ? 'remote' : 'again';
}

export function otherTvDetail(name: string): string {
  return $localize`:@@tv.notice.other-tv.detail:Outra TV está disponível: ${name}:name:.`;
}

export function otherTvButtonName(name: string): string {
  return $localize`:@@tv.notice.other-tv.button:Usar ${name}:name:`;
}

export function pairingDetail(canPair: boolean): string {
  return canPair
    ? $localize`:@@tv.notice.pair.detail:Sem pareamento válido com a TV.`
    : $localize`:@@tv.notice.pair.detail-guest:Peça a quem administra o app para parear a TV.`;
}

export function permissionOwnerDetail(): string {
  return $localize`:@@tv.notice.permission.owner:Peça a quem controla a TV para escolher Permitir na tela dela.`;
}

/** The name of the entry of the menu: the line is the same offer. */
export function pcOfferLabel(): string {
  return $localize`:@@tv.access.title:Usar Também pelo PC`;
}

export function pcOfferDetail(): string {
  return $localize`:@@tv.notice.pc-offer:Um PC seu pode controlar esta TV, sem outra pergunta nela.`;
}

export function pcCodeLabel(): string {
  return $localize`:@@tv.access.window.title:Digite o Código`;
}

export function pcCodeDetail(pc: string): string {
  return $localize`:@@tv.notice.pc-code:Digite o código que está no PC ${pc}:pc:.`;
}

export function slowDetail(): string {
  return $localize`:@@tv.notice.slow.detail:A TV não está respondendo.`;
}

export function phoneAloneDetail(): string {
  return $localize`:@@tv.notice.phone-alone:O controle funciona pela mesma rede da TV. O resto volta com a conexão.`;
}

export function adbWaitingDetail(): string {
  return $localize`:@@tv.notice.adb.waiting:Aceite na TV e marque Sempre permitir.`;
}

export function adbDoneDetail(): string {
  return $localize`:@@tv.notice.adb.done:Pronto: a TV liberou o UniOver.`;
}

export function adbClearedDetail(): string {
  return $localize`:@@tv.notice.adb.cleared:Permissão apagada: a TV mudou. Peça de novo.`;
}

export function adbDetail(phase: AdbSheetPhase): string {
  switch (phase) {
    case 'asking':
      return $localize`:@@tv.notice.adb.asking:A TV vai mostrar um pedido do UniOver. Aceite na TV e marque Sempre permitir.`;
    case 'expired':
      return $localize`:@@tv.notice.adb.expired:Ninguém aceitou na TV. Pedir de novo?`;
    case 'unreachable':
      return $localize`:@@tv.notice.adb.unreachable:A TV não respondeu. Ligue-a e tente de novo.`;
    case 'noprompt':
      return $localize`:@@tv.notice.adb.noprompt:A TV não mostrou o pedido. Tente de novo.`;
    case 'notfound':
      return $localize`:@@tv.notice.adb.notfound:Outro aparelho respondeu no endereço da TV. Peça ao dono da TV.`;
    case 'failed':
      return $localize`:@@tv.notice.adb.failed:Não deu certo agora. Tente de novo.`;
    default:
      return $localize`:@@tv.notice.adb.intro:A TV precisa liberar o UniOver.`;
  }
}

/** The whole instruction, in the panel that "Ver" opens. */
export function wakeDetail(hint: TvWakeHint): string {
  return hint === 'replug'
    ? $localize`:@@tv.notice.wake.replug:A TV não ligou pela rede. Ligue pelo controle; se não acender, tire da tomada e ligue de novo.`
    : $localize`:@@tv.notice.wake.screenless-off:Para ligar a TV pelo celular, ative nela: Configurações > Sistema > Energia > Screenless service.`;
}
