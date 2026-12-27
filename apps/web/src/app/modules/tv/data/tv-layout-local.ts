import {
  LAYOUT_KEYS,
  layoutOf,
  parsePrefs,
  pickLayout,
  type TvLayoutValue,
} from './tv-prefs-value';

export function tvLayoutCacheKey(tvId: string): string {
  return `uniover.tv.layout.v1.${encodeURIComponent(tvId)}`;
}

export function tvLayoutPendingKey(tvId: string): string {
  return `uniover.tv.layout.pending.${encodeURIComponent(tvId)}`;
}

/** A cópia no aparelho da disposição comum de cada TV e das mudanças do dono ainda sem confirmação. */
export class TvLayoutLocal {
  /** Os campos que o dono mudou e o servidor ainda não confirmou, por TV (também guardados no aparelho). */
  private readonly edits = new Map<string, Partial<TvLayoutValue>>();

  constructor(
    private readonly storage: Storage | null,
    private readonly changed: () => void,
  ) {}

  /** A última disposição vista desta TV; para o dono, com as mudanças dele que o servidor ainda não confirmou. */
  readBase(serverId: string | null, role: string | null): TvLayoutValue | null {
    if (!serverId) return null;
    try {
      const raw = this.storage?.getItem(tvLayoutCacheKey(serverId));
      if (!raw) return null;
      const edit = role === 'owner' ? this.readEdits(serverId) : null;
      return layoutOf(parsePrefs({ ...JSON.parse(raw), ...edit }));
    } catch {
      return null;
    }
  }

  writeBase(serverId: string, value: TvLayoutValue | null): void {
    try {
      const key = tvLayoutCacheKey(serverId);
      if (value === null) this.storage?.removeItem(key);
      else this.storage?.setItem(key, JSON.stringify(value));
    } catch {
      // A base recebida segue em memória enquanto o armazenamento estiver bloqueado.
    }
    this.changed();
  }

  /**
   * As mudanças do dono ainda sem confirmação, só os campos mudados. Uma gravação pendente de antes (o documento todo)
   * é lida como mudança de todos os campos, que é o que ela já era.
   */
  readEdits(serverId: string): Partial<TvLayoutValue> | null {
    const inMemory = this.edits.get(serverId);
    if (inMemory) return inMemory;
    try {
      const raw = this.storage?.getItem(tvLayoutPendingKey(serverId));
      const parsed: unknown = raw ? JSON.parse(raw) : null;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
      const fields = LAYOUT_KEYS.filter((key) => Object.hasOwn(parsed, key));
      return fields.length > 0 ? pickLayout(layoutOf(parsePrefs(parsed)), fields) : null;
    } catch {
      return null;
    }
  }

  writeEdits(serverId: string, edit: Partial<TvLayoutValue>): void {
    this.edits.set(serverId, edit);
    try {
      this.storage?.setItem(tvLayoutPendingKey(serverId), JSON.stringify(edit));
    } catch {
      // Sem armazenamento, a mudança ainda é enviada nesta sessão.
    }
    this.changed();
  }

  /** Larga só a cópia em memória; a guardada no aparelho fica com quem chama. */
  forgetEdits(serverId: string): void {
    this.edits.delete(serverId);
  }

  /** Esquece as mudanças enviadas, se nada mudou depois do envio (o que mudou segue na fila). */
  clearEdits(serverId: string, sent: Partial<TvLayoutValue>): void {
    if (JSON.stringify(this.readEdits(serverId)) !== JSON.stringify(sent)) return;
    this.edits.delete(serverId);
    try {
      this.storage?.removeItem(tvLayoutPendingKey(serverId));
    } catch {
      // A resposta do servidor já confirmou a mudança.
    }
  }
}
