import { PC_CLIPBOARD_MAX } from './pc-types';

/**
 * O texto que outro app compartilhou e que a pessoa escolheu mandar para o PC. Quem o guarda é a tela de compartilhar dos
 * Vídeos (`pending-share-storage.ts`): um módulo nunca importa de outro, então a chave e o formato se repetem lá e cá.
 */
export const PENDING_PC_TEXT_KEY = 'uniover.pc.pending_text';
const MAX_AGE_MS = 60 * 60 * 1000;

export interface PendingPcText {
  readonly text: string;
  /** O texto compartilhado passava do limite: aqui está só o começo dele. */
  readonly cut: boolean;
}

/**
 * Lê o texto que espera nesta aba e o apaga na mesma hora, valha ou não. Só devolve o que esta conta guardou há menos de uma
 * hora e dentro do limite: o registro vem de fora do app e não é confiável.
 */
export function takePendingPcText(accountId: string | null): PendingPcText | null {
  try {
    const raw = sessionStorage.getItem(PENDING_PC_TEXT_KEY);
    if (raw === null) return null;
    sessionStorage.removeItem(PENDING_PC_TEXT_KEY);
    const record = JSON.parse(raw) as Record<string, unknown> | null;
    if (typeof record !== 'object' || record === null) return null;
    const { text, cut, timestamp } = record;
    if (accountId === null || record['accountId'] !== accountId) return null;
    if (typeof timestamp !== 'number' || !(Date.now() - timestamp <= MAX_AGE_MS)) return null;
    if (typeof text !== 'string' || text === '' || text.length > PC_CLIPBOARD_MAX) return null;
    return { text, cut: cut === true };
  } catch {
    // Armazenamento bloqueado ou registro ilegível: a caixa abre vazia.
    return null;
  }
}
