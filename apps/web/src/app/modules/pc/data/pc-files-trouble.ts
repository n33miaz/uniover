import { HttpErrorResponse } from '@angular/common/http';
import { isPermissionDenied, isStepUpRequired, problemOf } from '../../../core/auth/api-problem';
import type { DirectOpenCause } from '../../../core/direct/direct-failure';
import { FilesChannelClosed } from '../../../core/direct/files-channel';
import { FilesCut, FilesRefused } from '../../../core/direct/files-transfer';
import {
  DEVICE_DENIED_PROBLEM,
  DEVICE_PENDING_PROBLEM,
  KEY_UNSUPPORTED_PROBLEM,
  pcFailureOf,
  type PcFailureKind,
} from './pc-failure';
import { directOpenDetail } from './screen-failure';

/** `type` (suffix) of the refusal of the PC about a file; `reason` says which one. */
export const FILES_REFUSED_PROBLEM = 'pc-files-refused';
export const FILES_DISABLED_PROBLEM = 'pc-files-disabled';
const DIRECT_UNAVAILABLE_PROBLEM = 'pc-direct-unavailable';

/**
 * What a failure means for the transfers:
 * - `file`: only this file fails, the next ones go on;
 * - `again`: it passes by itself, so it is tried again and only told when it lasts;
 * - `restart`: as `again`, but nothing already transferred counts any more;
 * - `person`: it waits for the person to do something and ask again;
 * - `closed`: asking again changes nothing.
 */
export type PcFilesTroubleKind = 'file' | 'again' | 'restart' | 'person' | 'closed';

export interface PcFilesTrouble {
  readonly kind: PcFilesTroubleKind;
  readonly text: string;
}

/** A trouble this side already knows, on its way to whoever tells it. */
export class PcFilesError extends Error {
  constructor(readonly trouble: PcFilesTrouble) {
    super(trouble.kind);
  }
}

const trouble = (kind: PcFilesTroubleKind, text: string): PcFilesTrouble => ({ kind, text });

export const filesForbidden = (): PcFilesTrouble =>
  trouble('closed', $localize`:@@pc.files.forbidden:Sua conta não tem permissão para arquivos.`);

const farAway = (): PcFilesTrouble =>
  trouble(
    'again',
    $localize`:@@pc.files.far:Para enviar arquivos, fique na mesma rede do PC. O texto funciona de qualquer lugar.`,
  );

const waitsForPc = (): PcFilesTrouble =>
  trouble('person', $localize`:@@pc.files.pending:Aceite no PC para continuar.`);

const deniedOnPc = (): PcFilesTrouble =>
  trouble(
    'closed',
    $localize`:@@pc.files.denied:Alguém respondeu Não no PC. Tente de novo daqui a uma hora.`,
  );

/** Why the control channel, which the files hang from, is not open. */
export function channelTrouble(cause: DirectOpenCause): PcFilesTrouble {
  switch (cause) {
    case 'open-timeout':
    case 'start-timeout':
    case 'clock-timeout':
    case 'connection-failed':
      return farAway();
    case 'device-pending':
      return waitsForPc();
    case 'device-denied':
      return deniedOnPc();
    case 'device-unknown':
    case 'forbidden':
      return trouble(
        cause === 'forbidden' ? 'closed' : 'again',
        pcFailureOf(
          new HttpErrorResponse({
            status: 403,
            error: { type: cause === 'forbidden' ? cause : `pc-${cause}` },
          }),
        ).message,
      );
    default:
      return trouble('again', directOpenDetail(cause));
  }
}

/** Without WebRTC in this browser there is no way for the bytes. */
export const noDirectChannel = (): PcFilesTrouble => ({ ...farAway(), kind: 'closed' });

export function troubleOf(error: unknown): PcFilesTrouble {
  if (error instanceof PcFilesError) return error.trouble;
  if (error instanceof FilesRefused) return refusal(error.reason, error.missingBytes);
  if (error instanceof FilesChannelClosed) {
    return problemOf(error.error) ? troubleOf(error.error) : channelTrouble(error.reason);
  }
  if (error instanceof FilesCut) return farAway();
  // The file of the phone moved, changed or lost its permission after it was picked.
  if (error instanceof DOMException) {
    return trouble(
      'file',
      $localize`:@@pc.files.unreadable:o celular não conseguiu ler o arquivo.`,
    );
  }
  const problem = problemOf(error);
  // Anything else is this side or the PC out of the protocol: the channel starts over.
  if (!problem) return trouble('again', pcFailureOf(error).message);
  if (isStepUpRequired(problem)) {
    return trouble(
      'person',
      $localize`:@@pc.files.step-up:Confirme com a passkey para usar os arquivos.`,
    );
  }
  if (isPermissionDenied(problem)) return filesForbidden();
  switch (problem.kind) {
    case FILES_REFUSED_PROBLEM: {
      const body = (error as HttpErrorResponse).error as Record<string, unknown>;
      const missing = body['missingBytes'];
      return refusal(String(body['reason']), typeof missing === 'number' ? missing : null);
    }
    case FILES_DISABLED_PROBLEM:
      return trouble(
        'closed',
        $localize`:@@pc.files.disabled:A troca de arquivos com o PC está desativada.`,
      );
    case DEVICE_PENDING_PROBLEM:
      return waitsForPc();
    case DEVICE_DENIED_PROBLEM:
      return deniedOnPc();
    case DIRECT_UNAVAILABLE_PROBLEM:
      return farAway();
    case KEY_UNSUPPORTED_PROBLEM:
      return trouble('person', pcFailureOf(error).message);
  }
  if (problem.status === 400) return nameRefused();
  return trouble('again', pcFailureOf(error).message);
}

const nameRefused = () =>
  trouble('file', $localize`:@@pc.files.refused.name:o PC não aceita este nome.`);

/** The codes of the contract. The ones about a file complete the line that begins with its name. */
function refusal(reason: string, missingBytes: number | null): PcFilesTrouble {
  switch (reason) {
    case 'unsupported':
      return trouble(
        'person',
        $localize`:@@pc.files.off:Ligue os arquivos no programa do PC para usar.`,
      );
    case 'busy':
      return trouble(
        'again',
        $localize`:@@pc.files.busy:O PC está ocupado com outra troca de arquivos.`,
      );
    case 'changed':
      return trouble(
        'restart',
        $localize`:@@pc.files.changed:O arquivo está mudando no PC. Feche-o e tente de novo.`,
      );
    case 'no_space':
      return trouble(
        'file',
        missingBytes === null
          ? $localize`:@@pc.files.refused.space:falta espaço no PC.`
          : $localize`:@@pc.files.refused.space-by:faltam ${fileSize(missingBytes)}:size: livres no PC.`,
      );
    case 'too_big':
      return trouble('file', $localize`:@@pc.files.refused.size:é grande demais para o PC.`);
    case 'name':
    case 'too_long':
      return nameRefused();
    case 'cloud':
      return trouble(
        'file',
        $localize`:@@pc.files.refused.cloud:está só na nuvem. Abra-o no PC antes.`,
      );
    case 'missing':
      return trouble('file', $localize`:@@pc.files.refused.missing:não está mais na pasta do PC.`);
    case 'corrupt':
      return trouble('file', $localize`:@@pc.files.refused.corrupt:os dados chegaram com erro.`);
    case 'denied':
    case 'hidden':
    case 'link':
    case 'place':
      return trouble('file', $localize`:@@pc.files.refused.denied:o PC não libera este arquivo.`);
    default:
      return trouble('file', $localize`:@@pc.files.refused.failed:o PC não concluiu a troca.`);
  }
}

/**
 * What a failure means for a folder: a list that did not come, or a change that did not end.
 * - `lost`: there is no way to the PC now; it goes on when there is;
 * - `again`: the PC may still be working, or has no turn now;
 * - `pending`: the owner has not answered on the PC yet;
 * - `refused`: the PC said no to this item or folder, for `reason`;
 * - `person`: it waits for the person to do something and ask again;
 * - `closed`: asking again changes nothing.
 */
export type PcFolderTroubleKind = 'lost' | 'again' | 'pending' | 'refused' | 'person' | 'closed';

export interface PcFolderTrouble {
  readonly kind: PcFolderTroubleKind;
  /** The code of the PC, when it was a refusal. */
  readonly reason: string | null;
  readonly text: string;
}

const LOST: ReadonlySet<PcFailureKind> = new Set<PcFailureKind>([
  'network',
  'offline',
  'reconnecting',
]);
const PASSING: ReadonlySet<PcFailureKind> = new Set<PcFailureKind>([
  'timeout',
  'rate-limited',
  'device-unknown',
]);

export const placeRefused = (): string =>
  $localize`:@@pc.files.folder.place:Este lugar não pode ser aberto pelo uniover.`;
export const nameUnfit = (): string =>
  $localize`:@@pc.files.folder.name:Este nome não serve no Windows.`;
export const onlyInCloud = (): string => $localize`:@@pc.files.folder.cloud:Não está neste PC`;

/** One whole line about a folder, for the page of the files. The transfers have theirs in {@link troubleOf}. */
export function folderTroubleOf(error: unknown): PcFolderTrouble {
  const problem = problemOf(error);
  const { kind, message } = pcFailureOf(error);
  const told = (kind: PcFolderTroubleKind, text: string, reason: string | null = null) => ({
    kind,
    reason,
    text,
  });
  if (!problem) return told('person', message);
  if (LOST.has(kind)) {
    return told(
      'lost',
      $localize`:@@pc.files.folder.lost:Sem conexão com o PC. Continua quando ela voltar.`,
    );
  }
  if (PASSING.has(kind)) return told('again', message);
  if (problem.kind === DEVICE_PENDING_PROBLEM) return told('pending', waitsForPc().text);
  if (problem.kind === FILES_REFUSED_PROBLEM) {
    const body = (error as HttpErrorResponse).error as Record<string, unknown>;
    const reason = String(body['reason']);
    const missing = body['missingBytes'];
    if (reason === 'busy') return told('again', refusal(reason, null).text, reason);
    if (reason === 'unsupported') return told('person', refusal(reason, null).text, reason);
    return told(
      'refused',
      folderRefusal(reason, typeof missing === 'number' ? missing : null),
      reason,
    );
  }
  if (problem.status === 400) return told('refused', nameUnfit(), 'name');
  const known = troubleOf(error);
  if (known.kind === 'closed') return told('closed', known.text);
  if (known.kind === 'person') return told('person', known.text);
  return told(
    'person',
    problem.status === 502
      ? $localize`:@@pc.files.folder.failed:O PC não concluiu o pedido.`
      : message,
  );
}

function folderRefusal(reason: string, missingBytes: number | null): string {
  switch (reason) {
    case 'denied':
    case 'hidden':
    case 'link':
    case 'place':
      return placeRefused();
    case 'name':
    case 'too_long':
      return nameUnfit();
    case 'no_space':
      return missingBytes === null
        ? $localize`:@@pc.files.folder.space:Não cabe no disco do PC.`
        : $localize`:@@pc.files.folder.space-by:Não cabe: faltam ${fileSize(missingBytes)}:size: no disco do PC.`;
    case 'cloud':
      return `${onlyInCloud()}.`;
    case 'missing':
      return $localize`:@@pc.files.folder.missing:Não está mais nesta pasta do PC.`;
    case 'exists':
      return $localize`:@@pc.files.folder.exists:Já existe um item com esse nome aqui.`;
    case 'changed':
      return refusal(reason, null).text;
    default:
      return $localize`:@@pc.files.folder.failed:O PC não concluiu o pedido.`;
  }
}

const UNITS = ['B', 'KB', 'MB', 'GB'] as const;

/** A size for the screen, in powers of 1024 as Windows shows it: "3,4 MB". */
export function fileSize(bytes: number): string {
  const power = bytes < 1 ? 0 : Math.min(UNITS.length - 1, Math.floor(Math.log2(bytes) / 10));
  const value = bytes / 1024 ** power;
  const digits = power > 1 && value < 100 ? 1 : 0;
  return `${value.toLocaleString('pt-BR', { maximumFractionDigits: digits })} ${UNITS[power]}`;
}
